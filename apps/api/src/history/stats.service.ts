import { Injectable, NotFoundException } from '@nestjs/common';
import { retirementCutAt, type PlaceLink } from '@qtech-ems/contracts';
import { MeterReplacementRepository } from '../app-db/meter-replacement.repositories';
import { QueryReader } from '../common/query-reader';
import { currentQuerySignal } from '../db/query-cancel';
import { HistoryRepository, type DeviceRecord, type TagInfo } from './history.repository';
import { isDemandRead, PlaceDemand, placePieces, unitFactor, type PlacePiece } from './place-stats';
import { StatsRepository, StatsSource } from './stats.repository';

export const STATS_MAX_KEYS = 20;
/** Ranges up to this read sample_1m, longer ones sample_1h (same cut-off as ems_trend). */
export const STATS_MINUTE_SPAN_MS = 2 * 86_400_000;
/** At most this many windows per `windowMax` call (one aggregate per window inside) ... */
export const BUCKET_MAX_BATCH = 60;
/** ... and at most this many window x tag cells, so a site with many meters stays far inside the statement timeout. */
export const BUCKET_MAX_CELLS = 2000;

/** Windows per `windowMax` call for a read of `tagCount` tags: 60 at most, and about 2000 window x tag cells. */
export function bucketMaxBatchSize(tagCount: number): number {
  return Math.max(
    1,
    Math.min(BUCKET_MAX_BATCH, Math.floor(BUCKET_MAX_CELLS / Math.max(1, tagCount))),
  );
}
/** How long the replaced-meter links are kept, so that a request with many reads asks for them once. */
export const LINKS_KEPT_MS = 2000;
const STATS_MAX_SPAN_MS = 5 * 365 * 86_400_000;

export interface StatsQuery {
  keys: string[];
  from: Date;
  to: Date;
}

export function parseStatsQuery(q: Record<string, unknown>): StatsQuery {
  const r = new QueryReader(q);
  const keys = r.idList('keys', STATS_MAX_KEYS, true);
  const from = r.instant('from', true);
  const to = r.instant('to', true);
  r.range(from, to, STATS_MAX_SPAN_MS, '5 years');
  r.done();
  return { keys: [...new Set(keys)], from: from!, to: to! };
}

export interface StatEntry {
  key: string;
  unit: string | null;
  min: number | null;
  minAt: string | null;
  max: number | null;
  maxAt: string | null;
  avg: number | null;
  resolution: StatsSource;
  error?: 'not_found' | 'not_analog';
}

export interface DeviceStats {
  deviceId: string;
  from: string;
  to: string;
  resolution: StatsSource;
  stats: StatEntry[];
}

/** The part of `StatEntry` the demand report reads: one analog tag's maximum in a window, with its time. */
export interface BucketMaxEntry {
  key: string;
  unit: string | null;
  max: number | null;
  maxAt: string | null;
}

/**
 * The end of `[from, to)` for a device: a retired device whose retirement date falls strictly inside the window is
 * cut at the date (OD-05, C-4); anything else keeps `to`. A window that ends up empty reads nothing.
 */
function cutAtRetirement(
  d: { enabled: boolean; retired_at?: Date | null },
  from: Date,
  to: Date,
): Date {
  const cut = retirementCutAt({ enabled: d.enabled, retiredAt: d.retired_at }, to);
  // a date at or before the window start leaves an empty window (nothing is read)
  return cut === null ? to : cut.getTime() > from.getTime() ? cut : from;
}

const inPlace = (deviceId: string, links: readonly PlaceLink[]): boolean =>
  links.some((l) => l.oldDeviceId === deviceId || l.newDeviceId === deviceId);

@Injectable()
export class StatsService {
  constructor(
    private readonly history: HistoryRepository,
    private readonly repo: StatsRepository,
    private readonly replacements: MeterReplacementRepository,
  ) {}

  private kept?: { at: number; links: PlaceLink[] };
  private reading?: Promise<PlaceLink[]>;

  /** The links that are not undone, of every site; none where the database cannot hold them. */
  private async links(): Promise<PlaceLink[]> {
    // a steady clock: setting the PC's clock back must not keep old links
    if (this.kept && performance.now() - this.kept.at < LINKS_KEPT_MS) return this.kept.links;
    const read = async () => {
      const stored = await this.replacements.list();
      const links = stored === 'not_available' ? [] : stored.filter((l) => !l.undoneAt);
      this.kept = { at: performance.now(), links };
      return links;
    };
    // a job that can be cancelled never shares its read: its cancel must not fail another request
    if (currentQuerySignal()) return read();
    this.reading ??= read().finally(() => (this.reading = undefined));
    return this.reading;
  }

  /** Demand readings per tag and site month (see the repository); the tariff preview keys its kept months on it. */
  demandByMonth(keys: readonly string[], from: Date, to: Date) {
    return this.repo.demandByMonth([...keys], from, to);
  }

  /**
   * Min / max with timestamps and average of analog tags of one device over [from, to).
   * `StatsService.stats(deviceId, keys, from, to)` is the entry point other services (cost, demand) call.
   */
  async stats(deviceId: string, keys: string[], from: Date, to: Date): Promise<DeviceStats> {
    const device = await this.history.getDevice(deviceId);
    if (!device) {
      throw new NotFoundException(`device "${deviceId}" not found`);
    }
    const links = await this.links();
    if (inPlace(deviceId, links)) return this.placeStats(device, keys, from, to, links);
    // OD-05 (C-4): a retired meter is read only up to its retirement date when that falls inside the window.
    const reported = to;
    to = cutAtRetirement(device, from, to);
    const resolution: StatsSource =
      to.getTime() - from.getTime() <= STATS_MINUTE_SPAN_MS ? '1m' : '1h';
    const infos = await this.history.findTags(keys.map((k) => [deviceId, k] as const));
    const byKey = new Map(infos.map((t) => [t.key, t]));
    const analog = infos.filter((t) => !t.is_counter);
    const rows = analog.length
      ? await this.repo.stats(
          analog.map((t) => t.id),
          from,
          to,
          resolution,
        )
      : [];
    const byTag = new Map(rows.map((r) => [r.tag_id, r]));

    const stats: StatEntry[] = [];
    for (const key of keys) {
      const t = byKey.get(key);
      const empty = { min: null, minAt: null, max: null, maxAt: null, avg: null, resolution };
      if (!t) {
        stats.push({ key, unit: null, ...empty, error: 'not_found' });
        continue;
      }
      if (t.is_counter) {
        stats.push({ key, unit: t.unit, ...empty, error: 'not_analog' });
        continue;
      }
      const r = byTag.get(t.id);
      if (!r) {
        stats.push({ key, unit: t.unit, ...empty });
        continue;
      }
      let minAt = r.min_at;
      let maxAt = r.max_at;
      if (resolution === '1h') {
        // Hourly buckets locate the hour; the minute comes from sample_1m while it is retained.
        if (minAt && r.min !== null)
          minAt = (await this.repo.refineMinute(t.id, minAt, 'min', r.min)) ?? minAt;
        if (maxAt && r.max !== null)
          maxAt = (await this.repo.refineMinute(t.id, maxAt, 'max', r.max)) ?? maxAt;
      }
      stats.push({
        key,
        unit: t.unit,
        min: r.min,
        minAt: minAt ? minAt.toISOString() : null,
        max: r.max,
        maxAt: maxAt ? maxAt.toISOString() : null,
        avg: r.avg,
        resolution,
      });
    }
    return { deviceId, from: from.toISOString(), to: reported.toISOString(), resolution, stats };
  }

  /** `stats` of a place with replaced meters: each meter over its own part, never added (F-11). */
  private async placeStats(
    device: DeviceRecord,
    keys: string[],
    from: Date,
    to: Date,
    links: readonly PlaceLink[],
  ): Promise<DeviceStats> {
    const meter = { enabled: device.enabled, retiredAt: device.retired_at };
    const { source: resolution, pieces } = placePieces(
      device.id,
      meter,
      links,
      from,
      to,
      STATS_MINUTE_SPAN_MS,
    );
    const { tags, unit } = await this.placeTags(device.id, pieces, keys);
    const found = new Map<
      string,
      {
        min: number | null;
        minAt: Date | null;
        max: number | null;
        maxAt: Date | null;
        sum: number;
        n: number;
      }
    >();
    const demand = isDemandRead(keys) ? new PlaceDemand() : undefined;
    for (const piece of pieces) {
      const own = tags.filter((t) => t.device_id === piece.deviceId && !t.is_counter);
      if (own.length === 0) continue;
      const rows = await this.repo.stats(
        own.map((t) => t.id),
        piece.from,
        piece.to,
        piece.source,
      );
      for (const r of rows) {
        const t = own.find((x) => x.id === r.tag_id)!;
        let { min_at: minAt, max_at: maxAt } = r;
        if (piece.source === '1h') {
          if (minAt && r.min !== null)
            minAt = (await this.repo.refineMinute(t.id, minAt, 'min', r.min)) ?? minAt;
          if (maxAt && r.max !== null)
            maxAt = (await this.repo.refineMinute(t.id, maxAt, 'max', r.max)) ?? maxAt;
        }
        demand?.add(piece.deviceId, t.key, t.unit, r.max, maxAt?.toISOString() ?? null);
        const f = unitFactor(t.unit, unit.get(t.key)!);
        if (f === null) continue;
        const s = found.get(t.key) ?? {
          min: null,
          minAt: null,
          max: null,
          maxAt: null,
          sum: 0,
          n: 0,
        };
        // of two equal values the earlier one keeps the time, as inside one meter
        if (r.min !== null && (s.min === null || r.min * f < s.min)) {
          s.min = r.min * f;
          s.minAt = minAt;
        }
        if (r.max !== null && (s.max === null || r.max * f > s.max)) {
          s.max = r.max * f;
          s.maxAt = maxAt;
        }
        if (r.avg !== null) {
          s.sum += r.avg * f * (r.n ?? 0);
          s.n += r.n ?? 0;
        }
        found.set(t.key, s);
      }
    }
    const stats = keys.map((key): StatEntry => {
      const empty = { min: null, minAt: null, max: null, maxAt: null, avg: null, resolution };
      const t = tags.find((x) => x.key === key);
      if (!t) return { key, unit: null, ...empty, error: 'not_found' };
      if (tags.every((x) => x.key !== key || x.is_counter))
        return { key, unit: t.unit, ...empty, error: 'not_analog' };
      const s = found.get(key);
      if (!s) return { key, unit: unit.get(key)!, ...empty };
      return {
        key,
        unit: unit.get(key)!,
        min: s.min,
        minAt: s.minAt ? s.minAt.toISOString() : null,
        max: s.max,
        maxAt: s.maxAt ? s.maxAt.toISOString() : null,
        avg: s.n > 0 ? s.sum / s.n : null,
        resolution,
      };
    });
    demand?.apply(stats);
    return {
      deviceId: device.id,
      from: from.toISOString(),
      to: to.toISOString(),
      resolution,
      stats,
    };
  }

  /**
   * The tags of every meter of the place, and the unit each key is given in: that of the meter asked for, else of
   * the newest one that has it. A meter in another power unit is converted; a unit that cannot be compared is left
   * out.
   */
  private async placeTags(
    deviceId: string,
    pieces: readonly PlacePiece[],
    keys: readonly string[],
  ) {
    const ids = [...new Set([...pieces.map((p) => p.deviceId), deviceId])];
    const tags: TagInfo[] = await this.history.findTags(
      ids.flatMap((d) => keys.map((k) => [d, k] as const)),
    );
    const newestFirst = [deviceId, ...[...pieces].reverse().map((p) => p.deviceId)];
    const unit = new Map<string, string | null>();
    for (const d of newestFirst)
      for (const t of tags) if (t.device_id === d && !unit.has(t.key)) unit.set(t.key, t.unit);
    return { tags, unit };
  }

  /** `bucketMax` of one place: the highest value over its parts. */
  private async placeBucketMax(
    device: DeviceRecord,
    keys: readonly string[],
    windows: ReadonlyArray<{ from: Date; to: Date }>,
    links: readonly PlaceLink[],
  ): Promise<BucketMaxEntry[][]> {
    const meter = { enabled: device.enabled, retiredAt: device.retired_at };
    const pieces = windows.flatMap((w, i) =>
      placePieces(device.id, meter, links, w.from, w.to, STATS_MINUTE_SPAN_MS).pieces.map((p) => ({
        ...p,
        i,
      })),
    );
    const { tags, unit } = await this.placeTags(device.id, pieces, keys);
    const own = keys.filter((k) => tags.some((t) => t.key === k && !t.is_counter));
    const out: BucketMaxEntry[][] = windows.map(() =>
      own.map((key) => ({ key, unit: unit.get(key)!, max: null, maxAt: null })),
    );
    const demand = isDemandRead(keys) ? windows.map(() => new PlaceDemand()) : undefined;
    const groups = new Map<string, typeof pieces>();
    for (const p of pieces) {
      const k = `${p.source}|${p.deviceId}`;
      groups.set(k, [...(groups.get(k) ?? []), p]);
    }
    for (const group of groups.values()) {
      const [got] = await this.bucketMaxPlain([group[0]!.deviceId], keys, group, group[0]!.source);
      group.forEach((p, at) => {
        for (const e of got![at]!) {
          demand?.[p.i]!.add(p.deviceId, e.key, e.unit, e.max, e.maxAt);
          const f = unitFactor(e.unit, unit.get(e.key)!);
          const sofar = out[p.i]!.find((x) => x.key === e.key);
          if (f === null || !sofar || e.max === null) continue;
          const max = e.max * f;
          if (
            sofar.max === null ||
            max > sofar.max ||
            (max === sofar.max && e.maxAt! < sofar.maxAt!)
          ) {
            sofar.max = max;
            sofar.maxAt = e.maxAt;
          }
        }
      });
    }
    demand?.forEach((d, i) => d.apply(out[i]!));
    return out;
  }

  /**
   * The `max` / `maxAt` of `stats(device, keys, window.from, window.to)` for every device and window, in one
   * tag lookup and at most two aggregate reads (windows of up to two days read sample_1m, longer ones sample_1h
   * with the minute refined from sample_1m), instead of three or more round trips per window and device.
   * Result `[device][window]`: an entry per analog tag of the device among `keys`, with a null maximum where the
   * window has no data; counters and unknown tags have no entry (as `stats` reports them without a value).
   */
  async bucketMax(
    deviceIds: readonly string[],
    keys: readonly string[],
    windows: ReadonlyArray<{ from: Date; to: Date }>,
  ): Promise<BucketMaxEntry[][][]> {
    if (deviceIds.length === 0 || windows.length === 0 || keys.length === 0) {
      return deviceIds.map(() => windows.map(() => []));
    }
    const devices = new Map((await this.history.listDevices()).map((d) => [d.id, d] as const));
    const links = await this.links();
    const placed = deviceIds.filter((d) => devices.has(d) && inPlace(d, links));
    if (placed.length === 0) return this.bucketMaxMeters(deviceIds, keys, windows, devices);
    const others = deviceIds.filter((d) => !placed.includes(d));
    const rest = await this.bucketMaxMeters(others, keys, windows, devices);
    const out: BucketMaxEntry[][][] = [];
    for (const d of deviceIds) {
      out.push(
        placed.includes(d)
          ? await this.placeBucketMax(devices.get(d)!, keys, windows, links)
          : rest[others.indexOf(d)]!,
      );
    }
    return out;
  }

  /** `bucketMax` of meters without a link. */
  private async bucketMaxMeters(
    deviceIds: readonly string[],
    keys: readonly string[],
    windows: ReadonlyArray<{ from: Date; to: Date }>,
    devices: ReadonlyMap<string, DeviceRecord>,
  ): Promise<BucketMaxEntry[][][]> {
    // OD-05 (C-4): a retired meter is read only up to its retirement date, so it gets its own, shortened windows.
    const cuts = deviceIds.map((d) => {
      const dev = devices.get(d);
      if (!dev) return null;
      const ws = windows.map((w) => ({ from: w.from, to: cutAtRetirement(dev, w.from, w.to) }));
      return ws.some((w, i) => w.to !== windows[i]!.to) ? ws : null;
    });
    if (cuts.every((c) => c === null)) return this.bucketMaxPlain(deviceIds, keys, windows);
    const out: BucketMaxEntry[][][] = [];
    for (let i = 0; i < deviceIds.length; i++) {
      out.push((await this.bucketMaxPlain([deviceIds[i]!], keys, cuts[i] ?? windows))[0]!);
    }
    return out;
  }

  private async bucketMaxPlain(
    deviceIds: readonly string[],
    keys: readonly string[],
    windows: ReadonlyArray<{ from: Date; to: Date }>,
    source?: StatsSource,
  ): Promise<BucketMaxEntry[][][]> {
    const out: BucketMaxEntry[][][] = deviceIds.map(() => windows.map(() => []));
    if (deviceIds.length === 0 || windows.length === 0 || keys.length === 0) return out;
    const infos = (
      await this.history.findTags(deviceIds.flatMap((d) => keys.map((k) => [d, k] as const)))
    ).filter((t) => !t.is_counter);
    if (infos.length === 0) return out;
    const tagIds = infos.map((t) => t.id);
    const rank = new Map(keys.map((k, i) => [k, i]));

    const byResolution: Record<StatsSource, number[]> = { '1m': [], '1h': [] };
    windows.forEach((w, i) => {
      const r: StatsSource =
        source ?? (w.to.getTime() - w.from.getTime() <= STATS_MINUTE_SPAN_MS ? '1m' : '1h');
      byResolution[r].push(i);
    });
    const cell = new Map<string, { max: number | null; at: Date | null }>();
    for (const r of ['1m', '1h'] as const) {
      const idx = byResolution[r];
      if (idx.length === 0) continue;
      // Sequential batches: each aggregate stays small and a cancel stops between them.
      const rows: Awaited<ReturnType<StatsRepository['windowMax']>> = [];
      const size = bucketMaxBatchSize(tagIds.length);
      for (let b = 0; b < idx.length; b += size) {
        const part = idx.slice(b, b + size);
        const got = await this.repo.windowMax(
          tagIds,
          part.map((i) => windows[i]!),
          r,
        );
        for (const x of got) rows.push({ ...x, w: b + x.w });
      }
      const refined: Array<Date | null> =
        r === '1h'
          ? await this.repo.refineMinutes(
              rows
                .filter((x) => x.max_at && x.max !== null)
                .map((x) => ({ tagId: x.tag_id, hour: x.max_at!, value: x.max! })),
            )
          : [];
      let k = 0;
      for (const x of rows) {
        let at = x.max_at;
        if (r === '1h' && at && x.max !== null) at = refined[k++] ?? at;
        cell.set(`${x.tag_id}|${idx[x.w]!}`, { max: x.max, at });
      }
    }
    deviceIds.forEach((d, di) => {
      const tags = infos
        .filter((t) => t.device_id === d)
        .sort((a, b) => rank.get(a.key)! - rank.get(b.key)!);
      windows.forEach((_, wi) => {
        out[di]![wi] = tags.map((t) => {
          const c = cell.get(`${t.id}|${wi}`);
          return {
            key: t.key,
            unit: t.unit,
            max: c?.max ?? null,
            maxAt: c?.at && c.max !== null ? c.at.toISOString() : null,
          };
        });
      });
    });
    return out;
  }
}
