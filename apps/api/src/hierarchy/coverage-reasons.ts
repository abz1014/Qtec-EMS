import type { MissingReason } from '@qtech-ems/contracts';
import { AppConfig, DEFAULT_ONLINE_THRESHOLD_S } from '../config';
import { HistoryRepository } from '../history/history.repository';

/** The same look-back the overview uses for "latest". */
const LOOKBACK_DAYS = 3;

export const onlineThresholdMs = (config?: AppConfig): number =>
  (config?.onlineThresholdS ?? DEFAULT_ONLINE_THRESHOLD_S) * 1000;

/**
 * Why meters that have no data in a period have none (B-2): "communication lost" when the meter has no good
 * reading within the online threshold right now, else "no data in period". Read-only; a failed lookup
 * leaves the reason unknown (the note then names the meter only).
 */
export async function missingReasons(
  history: HistoryRepository,
  deviceIds: readonly string[],
  now: Date,
  thresholdMs: number,
): Promise<Map<string, MissingReason>> {
  const out = new Map<string, MissingReason>();
  if (deviceIds.length === 0) return out;
  const lastGood = new Map<string, number>();
  try {
    // only the missing meters are asked, never the whole site
    const lists = await Promise.all(
      [...new Set(deviceIds)].map((d) => history.latest(d, LOOKBACK_DAYS)),
    );
    for (const r of lists.flat()) {
      if (r.quality === 0) {
        lastGood.set(r.device_id, Math.max(lastGood.get(r.device_id) ?? 0, r.time.getTime()));
      }
    }
  } catch {
    return out;
  }
  for (const d of deviceIds) {
    const t = lastGood.get(d) ?? 0;
    out.set(d, t > 0 && now.getTime() - t <= thresholdMs ? 'no_data' : 'communication_lost');
  }
  return out;
}
