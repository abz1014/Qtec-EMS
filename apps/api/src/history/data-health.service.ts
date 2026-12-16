import { Injectable } from '@nestjs/common';
import { DataHealthQuery } from './dto';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { HistoryRepository } from './history.repository';
import { deviceWindow, earliest, minutesInRange } from './data-health-window';

export { minutesInRange };

export interface DeviceHealthDto {
  id: string;
  /** Percentage 0-100 rounded to 2 decimals; null while this meter is collecting (too little history). */
  pct: number | null;
  /** Newest good minute in range (ISO UTC), or null. */
  lastGood: string | null;
  /** True when this meter has too little history to judge; it is left out of the totals. */
  collecting?: true;
}

export interface DataHealthDto {
  /** null when there is nothing to measure (no enabled analog tags). */
  pct: number | null;
  goodSlots: number;
  expectedSlots: number;
  devices: DeviceHealthDto[];
  /** True when pct is null only because the system has not been collecting long enough to judge (new install). */
  collecting?: true;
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
    const rows = await this.repo.dataHealth(
      counts.map((c) => c.device_id),
      q.from,
      to,
    );
    const byDevice = new Map(rows.map((r) => [r.device_id, r]));
    const firsts = new Map(
      (
        await this.repo.firstAnalogSamples(
          counts.map((c) => c.device_id),
          to,
        )
      ).map((f) => [f.device_id, f.first_bucket]),
    );
    const siteFirst = earliest(firsts.values());

    let good = 0;
    let expected = 0;
    let anyMeasured = false;
    const devices: DeviceHealthDto[] = counts.map((c) => {
      const row = byDevice.get(c.device_id);
      const g = row?.good_slots ?? 0;
      const w = deviceWindow(q.from, to, firsts.get(c.device_id), siteFirst);
      const e = c.tags * w.minutes;
      if (!w.collecting) {
        good += g;
        expected += e;
        anyMeasured = true;
      }
      return {
        id: c.device_id,
        pct: w.collecting ? null : e > 0 ? round2((100 * g) / e) : 0,
        lastGood: row?.last_good ? row.last_good.toISOString() : null,
        ...(w.collecting ? { collecting: true as const } : {}),
      };
    });
    const out: DataHealthDto = {
      pct: expected > 0 ? round2((100 * good) / expected) : null,
      goodSlots: good,
      expectedSlots: expected,
      devices,
    };
    if (out.pct === null && counts.length > 0 && !anyMeasured) out.collecting = true;
    if (out.pct === null && q.nodeId !== undefined) {
      out.reason = `node "${q.nodeId}" has no enabled devices with analog tags`;
    }
    return out;
  }
}
