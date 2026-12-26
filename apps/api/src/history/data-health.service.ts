import { Injectable } from '@nestjs/common';
import { placeSegments, retirementShare, type PlaceLink } from '@qtech-ems/contracts';
import { MeterReplacementRepository } from '../app-db/meter-replacement.repositories';
import { DataHealthQuery } from './dto';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { HistoryRepository } from './history.repository';
import { placesOf, replacementNote } from './place-health';
import {
  NO_DATA_CAUSE_TEXT,
  NoDataCause,
  healthWindows,
  minutesInRange,
  type NoDataInfo,
} from './data-health-window';

export { minutesInRange };

export interface DeviceHealthDto {
  id: string;
  /** Percentage 0-100 rounded to 2 decimals; null while this meter is collecting (too little history). */
  pct: number | null;
  /** Newest good minute in range (ISO UTC), or null. */
  lastGood: string | null;
  /** True when this meter has too little history to judge; it is left out of the totals. */
  collecting?: true;
  /**
   * Set when nothing has been received from this meter for over 15 minutes. A working meter keeps its pct (the
   * outage lowers it); a meter on a site that has never reported has pct null.
   */
  noData?: NoDataDto;
  /** Set when the meter at this place was replaced and the range is not the new meter's alone (F-11). */
  note?: string;
}

export interface NoDataDto {
  since: string;
  cause: NoDataCause;
  message: string;
  /** Nothing in the last 30 days: show "No data received in the last 30 days" instead of the time. */
  overLookback?: true;
}

export interface DataHealthDto {
  /** null when there is nothing to measure (no enabled analog tags). */
  pct: number | null;
  goodSlots: number;
  expectedSlots: number;
  devices: DeviceHealthDto[];
  /** True when pct is null only because the system has not been collecting long enough to judge (new install). */
  collecting?: true;
  /**
   * Set when every meter in scope has received nothing for over 15 minutes (owner answers 4 and "yes show it", F-17):
   * since when, and the cause (`collector_not_connected` = no recent collector heartbeat; `no_meter_replies` =
   * collector running). pct is null when no meter ever reported, otherwise it is the real (lowered) percentage.
   * This is a setup/connection state, never "communication lost".
   */
  noData?: NoDataDto;
  /** Why pct is null, when it is. */
  reason?: string;
}

export const DATA_HEALTH_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 256;

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** The line of a place with replaced meters. */
interface PlaceHealth {
  good: number;
  expected: number;
  first: Date | undefined;
  lastGood: Date | null;
  note?: string;
}

/**
 * Data health: share of (enabled device's analog tag, minute) slots with sample_1m.n_good > 0
 * among the expected minutes in the range; minutes without a row count as missing.
 */
@Injectable()
export class DataHealthService {
  private readonly cache = new Map<string, { at: number; value: DataHealthDto }>();

  constructor(
    private readonly repo: HistoryRepository,
    private readonly hierarchy: HierarchyService,
    private readonly replacements: MeterReplacementRepository,
  ) {}

  /** Overridable clock for tests. */
  now(): number {
    return Date.now();
  }

  /** Forgets every cached answer (a retirement date changed, so a window's scope changed). */
  clearCache(): void {
    this.cache.clear();
  }

  async summary(q: DataHealthQuery): Promise<DataHealthDto> {
    const key = `${q.nodeId ?? ''}|${q.siteId ?? '*'}|${q.from.getTime()}|${q.to.getTime()}`;
    const t = this.now();
    const hit = this.cache.get(key);
    if (hit && t - hit.at < DATA_HEALTH_TTL_MS) return hit.value;

    const value = await this.compute(q);
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      for (const [k, v] of this.cache) if (t - v.at >= DATA_HEALTH_TTL_MS) this.cache.delete(k);
      if (this.cache.size >= MAX_CACHE_ENTRIES) this.cache.clear();
    }
    this.cache.set(key, { at: t, value });
    return value;
  }

  private async compute(q: DataHealthQuery): Promise<DataHealthDto> {
    // The minute in progress has no row yet (it is written once the minute ends): never count it as missing.
    const to = new Date(Math.floor(q.to.getTime() / 60_000) * 60_000);
    let siteId = q.siteId ?? null;
    let subtree: Set<string> | null = null;
    if (q.nodeId !== undefined) {
      // Unknown node -> 404 from the hierarchy service.
      const sub = await this.hierarchy.subtreeDevices(q.nodeId, q.siteId);
      siteId = sub.siteId;
      if (sub.deviceIds.length === 0) {
        return {
          pct: null,
          goodSlots: 0,
          expectedSlots: 0,
          devices: [],
          reason: `node "${q.nodeId}" has no devices below it`,
        };
      }
      subtree = new Set(sub.deviceIds);
    }
    let counts = await this.repo.analogTagCounts(siteId);
    if (subtree) counts = counts.filter((c) => subtree.has(c.device_id));
    // replaced meters (F-11). None, or no table, leaves everything as it was
    const stored = await this.replacements.list(siteId ?? undefined);
    const links = stored === 'not_available' ? [] : stored.filter((l) => !l.undoneAt);
    const places = placesOf(links);
    // an old meter switched on again elsewhere counts from its end at the place: its earlier minutes are the place's
    const endedAt = new Map(links.map((l) => [l.oldDeviceId, new Date(l.oldEndAt)]));
    counts = counts.map((c) => {
      const end = endedAt.get(c.device_id);
      return end && !(c.enabled_at && c.enabled_at > end) ? { ...c, enabled_at: end } : c;
    });
    // each meter is counted (good and expected minutes alike) from the same start: max(from, enabled_at, first reading)
    const starts = new Map(
      counts.flatMap((c) => (c.enabled_at ? [[c.device_id, c.enabled_at] as const] : [])),
    );
    const rows = await this.repo.dataHealth(
      counts.map((c) => c.device_id).filter((d) => !places.has(d)),
      q.from,
      to,
      starts,
    );
    const byDevice = new Map(rows.map((r) => [r.device_id, r]));
    const ids = [
      ...new Set([
        ...counts.map((c) => c.device_id),
        ...[...places.values()].flatMap((chain) =>
          chain.flatMap((l) => [l.oldDeviceId, l.newDeviceId]),
        ),
      ]),
    ];
    const firsts = new Map(
      (await this.repo.firstAnalogSamples(ids, to)).map((f) => [f.device_id, f.first_bucket]),
    );
    const lasts = new Map(
      (await this.repo.lastGoodReadings(ids)).map((f) => [f.device_id, f.last_bucket]),
    );
    const collector = await this.repo.collectorStatus();
    // OD-05 (C-4): a retired meter is judged only over the time before its retirement date.
    const retired = await this.retiredInScope(q, subtree);
    const placed = await this.placeLines(
      q.from,
      to,
      links,
      places,
      new Map([
        ...counts.map((c) => [c.device_id, { tags: c.tags, until: to }] as const),
        ...retired.map((r) => [r.id, { tags: r.tags, until: new Date(r.until) }] as const),
      ]),
      firsts,
      lasts,
    );
    const windows = healthWindows({
      from: q.from,
      to,
      // the database clock: enabled_at, the collector's first start and the buckets are database times
      now: collector.db_now.getTime(),
      devices: counts.map((c) => {
        const place = placed.get(c.device_id);
        if (place)
          return {
            id: c.device_id,
            // a place with a history is not new because its newest meter is
            enabledAt: place.first ? null : c.enabled_at,
            first: place.first,
            lastGood: place.lastGood,
            goodSlots: place.good,
          };
        return {
          id: c.device_id,
          enabledAt: c.enabled_at,
          first: firsts.get(c.device_id),
          // the stored value, or a newer one seen in the window (never hides a meter that is reading)
          lastGood: latestOf(lasts.get(c.device_id), byDevice.get(c.device_id)?.last_good),
          goodSlots: byDevice.get(c.device_id)?.good_slots ?? 0,
        };
      }),
      collector: { firstStartedAt: collector.first_started_at, ageSeconds: collector.beat_age_s },
    });
    const noDataDto = (n: NoDataInfo): NoDataDto => ({
      since: n.since.toISOString(),
      cause: n.cause,
      message: NO_DATA_CAUSE_TEXT[n.cause],
      ...(n.overLookback ? { overLookback: true as const } : {}),
    });

    // an old meter used at another node afterwards and retired there: its time at the place is the place's
    const since = (id: string) => {
      const end = endedAt.get(id);
      return end && end > q.from ? end : q.from;
    };
    const retiredRows = new Map(
      await Promise.all(
        retired
          .filter((r) => !placed.has(r.id))
          .map(async (r) => {
            const [row] = await this.repo.dataHealth([r.id], since(r.id), new Date(r.until));
            return [r.id, row] as const;
          }),
      ),
    );
    const all = [
      ...counts.map((c) => ({ id: c.device_id, tags: c.tags, mins: 0 })),
      ...retired.map((r) => ({
        id: r.id,
        tags: r.tags,
        mins: minutesInRange(since(r.id), new Date(r.until)),
      })),
    ];
    const retiredIds = new Set(retired.map((r) => r.id));
    let good = 0;
    let expected = 0;
    let anyMeasured = false;
    const devices: DeviceHealthDto[] = all.map((c) => {
      const isRetired = retiredIds.has(c.id);
      const row = isRetired ? retiredRows.get(c.id) : byDevice.get(c.id);
      const place = placed.get(c.id);
      const g = place?.good ?? row?.good_slots ?? 0;
      // A retired meter is judged over the part of the window before its date (OD-05); a live meter only over
      // the time the system has been collecting from it.
      const w = isRetired
        ? { minutes: c.mins, collecting: false, noData: null }
        : windows.byDevice.get(c.id)!;
      const e = place?.expected ?? c.tags * w.minutes;
      // On a site that has never reported there is nothing to score; a working meter that stopped stays scored.
      const unscored = w.collecting || (w.noData !== null && windows.siteNeverReported);
      if (!unscored) {
        good += g;
        expected += e;
        anyMeasured = true;
      }
      return {
        id: c.id,
        // nothing was expected (it did not exist yet in this window): no percentage, never 0 %
        pct: unscored || e <= 0 ? null : round2(Math.min(100, (100 * g) / e)),
        lastGood: (place ? place.lastGood : row?.last_good)?.toISOString() ?? null,
        ...(w.collecting ? { collecting: true as const } : {}),
        ...(w.noData ? { noData: noDataDto(w.noData) } : {}),
        ...(place?.note ? { note: place.note } : {}),
      };
    });
    const out: DataHealthDto = {
      pct: expected > 0 ? round2(Math.min(100, (100 * good) / expected)) : null,
      goodSlots: good,
      expectedSlots: expected,
      devices,
    };
    // A retired meter that is still measured does not hide "no data" for the live meters in scope.
    if (windows.noData) out.noData = noDataDto(windows.noData);
    else if (out.pct === null && counts.length > 0 && !anyMeasured) out.collecting = true;
    if (out.pct === null && q.nodeId !== undefined) {
      out.reason = `node "${q.nodeId}" has no enabled devices with analog tags`;
    }
    return out;
  }

  /**
   * The lines of the places in scope whose meter was replaced, by the newest meter: each meter over its own part
   * (`placeSegments`), the time between two meters expected from the meter that comes next and not received.
   * `scope` holds, for every newest meter shown, its analog tags and where its time ends.
   */
  private async placeLines(
    from: Date,
    to: Date,
    links: readonly PlaceLink[],
    places: ReadonlyMap<string, PlaceLink[]>,
    scope: ReadonlyMap<string, { tags: number; until: Date }>,
    firsts: ReadonlyMap<string, Date>,
    lasts: ReadonlyMap<string, Date>,
  ): Promise<Map<string, PlaceHealth>> {
    const shown = [...places].filter(([newest]) => scope.has(newest));
    if (shown.length === 0) return new Map();
    const devices = new Map((await this.repo.listDevices()).map((d) => [d.id, d] as const));
    const olds = shown.flatMap(([, chain]) => chain.map((l) => l.oldDeviceId));
    const oldTags = new Map(
      (await this.repo.analogTagCountsOf(olds)).map((t) => [t.device_id, t.tags] as const),
    );
    const lines = await Promise.all(
      shown.map(async ([newest, chain]) => {
        const own = scope.get(newest)!;
        const tags = new Map([...oldTags, [newest, own.tags]]);
        // the oldest meter says since when; without a reading of it from its time at the place, the later ones, not
        // before they took over. A reading a meter made after it left is not the place's.
        const leaves = new Map(chain.map((l) => [l.oldDeviceId, new Date(l.oldEndAt).getTime()]));
        const there = (id: string) => {
          const f = firsts.get(id);
          return f && f.getTime() < (leaves.get(id) ?? Infinity) ? f : undefined;
        };
        const later = chain.flatMap((l) => {
          const f = there(l.newDeviceId);
          return f ? [Math.max(f.getTime(), new Date(l.newStartAt).getTime())] : [];
        });
        const first =
          there(chain[0]!.oldDeviceId) ??
          (later.length > 0 ? new Date(Math.min(...later)) : undefined);
        const start = first && first > from ? first : from;
        const newestDevice = devices.get(newest)!;
        const segments = placeSegments(
          newest,
          links,
          new Map([
            [newest, { enabled: newestDevice.enabled, retiredAt: newestDevice.retired_at }],
          ]),
          from,
          to,
        );
        let good = 0;
        let expected = 0;
        let lastGood: Date | null = null;
        await Promise.all(
          segments.map(async (s) => {
            const a = s.from > start ? s.from : start;
            if (a >= s.to) return;
            expected += (tags.get(s.deviceId) ?? 0) * minutesInRange(a, s.to);
            const [row] = await this.repo.dataHealth([s.deviceId], a, s.to);
            good += row?.good_slots ?? 0;
            lastGood = latestOf(lastGood, row?.last_good) ?? null;
          }),
        );
        let gap = 0;
        for (const l of chain) {
          const a = new Date(Math.max(new Date(l.oldEndAt).getTime(), start.getTime()));
          const b = new Date(Math.min(new Date(l.newStartAt).getTime(), own.until.getTime()));
          if (a >= b) continue;
          gap += minutesInRange(a, b);
          expected += (tags.get(l.newDeviceId) ?? 0) * minutesInRange(a, b);
        }
        // the stored last reading, for a range that begins after it: only one from the meter's time at the place
        if (!lastGood) {
          const stored = lasts.get(newest);
          const taken = new Date(chain.at(-1)!.newStartAt);
          if (stored && stored >= taken) lastGood = stored;
          for (let i = chain.length - 1; !lastGood && i >= 0; i--) {
            const old = lasts.get(chain[i]!.oldDeviceId);
            if (old && old <= new Date(chain[i]!.oldEndAt)) lastGood = old;
          }
        }
        // every change the range is not wholly after
        const changes = chain.filter((l) => new Date(l.newStartAt) > start);
        const note =
          changes.length > 0
            ? replacementNote(changes, (d) => devices.get(d)?.name ?? d, gap)
            : undefined;
        return [newest, { good, expected, first, lastGood, note }] as const;
      }),
    );
    return new Map(lines);
  }

  /**
   * Retired meters with a known retirement date after the window start: they count for the part of the window before
   * the date (`until` = the earlier of the date and the window end). Placed meters only (the hierarchy lists them);
   * a node query keeps those below the node.
   */
  private async retiredInScope(
    q: DataHealthQuery,
    subtree: Set<string> | null,
  ): Promise<{ id: string; tags: number; until: string }[]> {
    // Cheap exit: no retired meter has a date after the window start (the usual case).
    const dated = (await this.repo.listDevices()).filter(
      (d) => !d.enabled && d.retired_at && d.retired_at.getTime() > q.from.getTime(),
    );
    if (dated.length === 0) return [];
    const sites =
      q.siteId !== undefined ? [q.siteId] : (await this.hierarchy.listSites()).map((s) => s.id);
    const found = new Map<string, string>();
    for (const site of sites) {
      for (const r of (await this.hierarchy.get(site)).retired) {
        if (subtree && !subtree.has(r.id)) continue;
        const share = retirementShare(r, q.from, q.to);
        if (!share.counts) continue;
        found.set(r.id, (share.until ?? q.to).toISOString());
      }
    }
    const out: { id: string; tags: number; until: string }[] = [];
    for (const [id, until] of found) {
      const tags = (await this.repo.listTags(id)).filter((t) => !t.is_counter).length;
      if (tags > 0) out.push({ id, tags, until });
    }
    return out;
  }
}

const latestOf = (a?: Date | null, b?: Date | null): Date | null | undefined =>
  a && b ? (a > b ? a : b) : (a ?? b);
