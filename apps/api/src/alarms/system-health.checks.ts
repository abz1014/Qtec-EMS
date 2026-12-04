import { Injectable } from '@nestjs/common';
import { HistoryRepository } from '../history/history.repository';

const MINUTE_MS = 60_000;
const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * The 5 minute scheduled check behind the "Data health below 90 % (1 h)" rule: per enabled meter, the share of
 * (analog tag, minute) slots with a good sample over the last whole hour (same definition as `DataHealthService`).
 * `pct` is null for a meter without analog tags (nothing to measure: the engine treats null as unknown, never as 0).
 */
@Injectable()
export class SystemHealthChecks {
  constructor(private readonly history: HistoryRepository) {}

  async dataHealth(
    siteId: string,
    deviceIds: readonly string[],
    now: number,
    windowMin = 60,
  ): Promise<{ deviceId: string; pct: number | null }[]> {
    if (deviceIds.length === 0) return [];
    const to = new Date(Math.floor(now / MINUTE_MS) * MINUTE_MS);
    const from = new Date(to.getTime() - windowMin * MINUTE_MS);
    const [tags, health] = await Promise.all([
      this.history.analogTagCounts(siteId),
      this.history.dataHealth([...deviceIds], from, to),
    ]);
    const tagCount = new Map(tags.map((t) => [t.device_id, Number(t.tags)]));
    const good = new Map(health.map((h) => [h.device_id, Number(h.good_slots)]));
    return deviceIds.map((deviceId) => {
      const expected = (tagCount.get(deviceId) ?? 0) * windowMin;
      return {
        deviceId,
        pct:
          expected > 0 ? round2(Math.min(100, ((good.get(deviceId) ?? 0) / expected) * 100)) : null,
      };
    });
  }
}
