import { Injectable } from '@nestjs/common';
import { HistoryRepository } from '../history/history.repository';
import { deviceWindow, earliest } from '../history/data-health-window';

const MINUTE_MS = 60_000;
const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * The 5 minute scheduled check behind the "Data health below 90 % (1 h)" rule: per enabled meter, the share of
 * (analog tag, minute) slots with a good sample over the last whole hour (same definition as `DataHealthService`).
 * `pct` is null for a meter without analog tags (nothing to measure: the engine treats null as unknown, never as 0).
 * The hour is clipped to start at the meter's first reading, and it is null (unknown, so no alarm) while under 10
 * minutes of history exist (fresh install, or a meter just added). A meter that was collecting and then stopped
 * keeps its full clipped window, so a real outage still lowers `pct`.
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
    const [tags, health, firstRows] = await Promise.all([
      this.history.analogTagCounts(siteId),
      this.history.dataHealth([...deviceIds], from, to),
      this.history.firstAnalogSamples([...deviceIds], to),
    ]);
    const first = new Map(firstRows.map((f) => [f.device_id, f.first_bucket]));
    const siteFirst = earliest(first.values());
    const tagCount = new Map(tags.map((t) => [t.device_id, Number(t.tags)]));
    const good = new Map(health.map((h) => [h.device_id, Number(h.good_slots)]));
    return deviceIds.map((deviceId) => {
      const tags = tagCount.get(deviceId) ?? 0;
      const w = deviceWindow(from, to, first.get(deviceId), siteFirst);
      const expected = tags * w.minutes;
      return {
        deviceId,
        pct:
          tags > 0 && !w.collecting && expected > 0
            ? round2(Math.min(100, ((good.get(deviceId) ?? 0) / expected) * 100))
            : null,
      };
    });
  }
}
