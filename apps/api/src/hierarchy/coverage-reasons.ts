import type { MissingReason } from '@qtech-ems/contracts';
import { AppConfig, DEFAULT_ONLINE_THRESHOLD_S } from '../config';
import { HistoryRepository } from '../history/history.repository';

/** The same look-back the overview uses for "latest". */
const LOOKBACK_DAYS = 3;

export const onlineThresholdMs = (config?: AppConfig): number =>
  (config?.onlineThresholdS ?? DEFAULT_ONLINE_THRESHOLD_S) * 1000;

export interface MissingReasonOptions {
  /**
   * The counter tag the total is made of. An online meter that has never recorded it is "no energy reading" (owner
   * answer 44); without it an online meter is "no data in period".
   */
  tagKey?: string;
  /** Meters left out by their setup (no tag, not a counter, unit): the reason is the setup, never the wiring (answer 22). */
  setup?: ReadonlyMap<string, MissingReason>;
}

/**
 * Why meters that have no data in a period have none (B-2, owner answers 10, 22, 29, 44): a setup problem is
 * "setup incomplete"; "communication lost" is a LIVE state, the meter has no good reading within the online threshold
 * right now; an online meter that never recorded its energy tag is "no energy reading"; otherwise "no data in
 * period". Read-only; a failed lookup leaves the reason unknown (the note then names the meter only).
 */
export async function missingReasons(
  history: HistoryRepository,
  deviceIds: readonly string[],
  now: Date,
  thresholdMs: number,
  opts: MissingReasonOptions = {},
): Promise<Map<string, MissingReason>> {
  const out = new Map<string, MissingReason>();
  if (deviceIds.length === 0) return out;
  const asked = [...new Set(deviceIds)].filter((d) => {
    const s = opts.setup?.get(d);
    if (s) out.set(d, s);
    return !s;
  });
  if (asked.length === 0) return out;
  const hasEnergyTag = new Set<string>();
  const lastGood = new Map<string, number>();
  try {
    // only the missing meters are asked, never the whole site
    const lists = await Promise.all(asked.map((d) => history.latest(d, LOOKBACK_DAYS)));
    for (const r of lists.flat()) {
      if (opts.tagKey !== undefined && r.key === opts.tagKey) hasEnergyTag.add(r.device_id);
      if (r.quality === 0) {
        lastGood.set(r.device_id, Math.max(lastGood.get(r.device_id) ?? 0, r.time.getTime()));
      }
    }
  } catch {
    return out;
  }
  for (const d of asked) {
    const t = lastGood.get(d) ?? 0;
    const online = t > 0 && now.getTime() - t <= thresholdMs;
    out.set(
      d,
      !online
        ? 'communication_lost'
        : opts.tagKey !== undefined && !hasEnergyTag.has(d)
          ? 'no_energy_reading'
          : 'no_data',
    );
  }
  return out;
}
