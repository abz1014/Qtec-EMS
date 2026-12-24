import { Injectable } from '@nestjs/common';
import { retirementShare } from '@qtech-ems/contracts';
import { DataHealthQuery } from './dto';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { HistoryRepository } from './history.repository';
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
    // each meter is counted (good and expected minutes alike) from the same start: max(from, enabled_at, first reading)
    const starts = new Map(
      counts.flatMap((c) => (c.enabled_at ? [[c.device_id, c.enabled_at] as const] : [])),
    );
    const rows = await this.repo.dataHealth(
      counts.map((c) => c.device_id),
      q.from,
      to,
      starts,
    );
    const byDevice = new Map(rows.map((r) => [r.device_id, r]));
    const ids = counts.map((c) => c.device_id);
    const firsts = new Map(
      (await this.repo.firstAnalogSamples(ids, to)).map((f) => [f.device_id, f.first_bucket]),
    );
    const lasts = new Map(
      (await this.repo.lastGoodReadings(ids)).map((f) => [f.device_id, f.last_bucket]),
    );
    const collector = await this.repo.collectorStatus();
    const windows = healthWindows({
      from: q.from,
      to,
      // the database clock: enabled_at, the collector's first start and the buckets are database times
      now: collector.db_now.getTime(),
      devices: counts.map((c) => ({
        id: c.device_id,
        enabledAt: c.enabled_at,
        first: firsts.get(c.device_id),
        // the stored value, or a newer one seen in the window (never hides a meter that is reading)
        lastGood: latestOf(lasts.get(c.device_id), byDevice.get(c.device_id)?.last_good),
        goodSlots: byDevice.get(c.device_id)?.good_slots ?? 0,
      })),
      collector: { firstStartedAt: collector.first_started_at, ageSeconds: collector.beat_age_s },
    });
    const noDataDto = (n: NoDataInfo): NoDataDto => ({
      since: n.since.toISOString(),
      cause: n.cause,
      message: NO_DATA_CAUSE_TEXT[n.cause],
      ...(n.overLookback ? { overLookback: true as const } : {}),
    });

    // OD-05 (C-4): a retired meter is judged only over the time before its retirement date.
    const retired = await this.retiredInScope(q, subtree);
    const retiredRows = new Map(
      await Promise.all(
        retired.map(async (r) => {
          const [row] = await this.repo.dataHealth([r.id], q.from, new Date(r.until));
          return [r.id, row] as const;
        }),
      ),
    );
    const all = [
      ...counts.map((c) => ({ id: c.device_id, tags: c.tags, mins: 0 })),
      ...retired.map((r) => ({
        id: r.id,
        tags: r.tags,
        mins: minutesInRange(q.from, new Date(r.until)),
      })),
    ];
    const retiredIds = new Set(retired.map((r) => r.id));
    let good = 0;
    let expected = 0;
    let anyMeasured = false;
    const devices: DeviceHealthDto[] = all.map((c) => {
      const isRetired = retiredIds.has(c.id);
      const row = isRetired ? retiredRows.get(c.id) : byDevice.get(c.id);
      const g = row?.good_slots ?? 0;
      // A retired meter is judged over the part of the window before its date (OD-05); a live meter only over
      // the time the system has been collecting from it.
      const w = isRetired
        ? { minutes: c.mins, collecting: false, noData: null }
        : windows.byDevice.get(c.id)!;
      const e = c.tags * w.minutes;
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
        lastGood: row?.last_good ? row.last_good.toISOString() : null,
        ...(w.collecting ? { collecting: true as const } : {}),
        ...(w.noData ? { noData: noDataDto(w.noData) } : {}),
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
