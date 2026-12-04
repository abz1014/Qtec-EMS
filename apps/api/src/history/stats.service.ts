import { Injectable, NotFoundException } from '@nestjs/common';
import { QueryReader } from '../common/query-reader';
import { HistoryRepository } from './history.repository';
import { StatsRepository, StatsSource } from './stats.repository';

export const STATS_MAX_KEYS = 20;
/** Ranges up to this read sample_1m, longer ones sample_1h (same cut-off as ems_trend). */
export const STATS_MINUTE_SPAN_MS = 2 * 86_400_000;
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

@Injectable()
export class StatsService {
  constructor(
    private readonly history: HistoryRepository,
    private readonly repo: StatsRepository,
  ) {}

  /**
   * Min / max with timestamps and average of analog tags of one device over [from, to).
   * `StatsService.stats(deviceId, keys, from, to)` is the entry point other services (cost, demand) call.
   */
  async stats(deviceId: string, keys: string[], from: Date, to: Date): Promise<DeviceStats> {
    if (!(await this.history.getDevice(deviceId))) {
      throw new NotFoundException(`device "${deviceId}" not found`);
    }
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
    return { deviceId, from: from.toISOString(), to: to.toISOString(), resolution, stats };
  }
}
