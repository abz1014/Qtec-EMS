import { Injectable, NotFoundException } from '@nestjs/common';
import { retirementCutAt } from '@qtech-ems/contracts';
import { QueryReader } from '../common/query-reader';
import { HistoryRepository } from './history.repository';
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

@Injectable()
export class StatsService {
  constructor(
    private readonly history: HistoryRepository,
    private readonly repo: StatsRepository,
  ) {}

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
    // OD-05 (C-4): a retired meter is read only up to its retirement date, so it gets its own, shortened windows.
    const devices = new Map((await this.history.listDevices()).map((d) => [d.id, d] as const));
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
        w.to.getTime() - w.from.getTime() <= STATS_MINUTE_SPAN_MS ? '1m' : '1h';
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
