import { Injectable } from '@nestjs/common';
import { HistoryRepository } from '../history/history.repository';
import { healthWindows } from '../history/data-health-window';

const MINUTE_MS = 60_000;
const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * The 5 minute scheduled check behind the "Data health below 90 % (1 h)" rule: per enabled meter, the share of
 * (analog tag, minute) slots with a good sample over the last whole hour (same definition as `DataHealthService`).
 * `pct` is null for a meter without analog tags (nothing to measure: the engine treats null as unknown, never as 0).
 * The hour is clipped to start at the meter's first reading, and it is null (unknown, so no alarm) while under 10
 * minutes of history exist (fresh install, or a meter just added). A meter that was collecting and then stopped
 * keeps its full clipped window, so a real outage still lowers `pct`. With no reading at all, the meter is unknown for
 * 15 minutes after the collector's first start (or its own enabled_at, if later) and counts as 0 % after that, so the
 * alarm fires (owner answer 4). A newly enabled meter gets the same 15 minutes, or until its first good reading
 * (owner answer 41).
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
    const tags = await this.history.analogTagCounts(siteId);
    const starts = new Map(
      tags.flatMap((t) => (t.enabled_at ? [[t.device_id, t.enabled_at] as const] : [])),
    );
    const [health, firstRows, collector] = await Promise.all([
      this.history.dataHealth([...deviceIds], from, to, starts),
      this.history.firstAnalogSamples([...deviceIds], to),
      this.history.collectorStatus(),
    ]);
    const first = new Map(firstRows.map((f) => [f.device_id, f.first_bucket]));
    const tagCount = new Map(tags.map((t) => [t.device_id, Number(t.tags)]));
    const enabledAt = new Map(tags.map((t) => [t.device_id, t.enabled_at]));
    const good = new Map(health.map((h) => [h.device_id, Number(h.good_slots)]));
    const windows = healthWindows({
      from,
      to,
      // the database clock (see healthWindows)
      now: collector.db_now.getTime(),
      devices: deviceIds.map((id) => ({
        id,
        enabledAt: enabledAt.get(id),
        first: first.get(id),
        goodSlots: good.get(id) ?? 0,
      })),
      collector: { firstStartedAt: collector.first_started_at, ageSeconds: collector.beat_age_s },
    });
    return deviceIds.map((deviceId) => {
      const tags = tagCount.get(deviceId) ?? 0;
      const w = windows.byDevice.get(deviceId)!;
      const expected = tags * w.minutes;
      // "No data" for over 15 minutes counts as 0 %, so the data-health alarm fires (owner answer 4).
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
