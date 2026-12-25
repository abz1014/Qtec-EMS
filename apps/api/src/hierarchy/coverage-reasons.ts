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

const STARTS_TTL_MS = 30_000;
const startsCache = new WeakMap<HistoryRepository, { at: number; enabled: Map<string, number> }>();

/**
 * When each meter starts to be measured: the later of its enabled_at and its first analog reading, the same start data
 * health uses (#286, owner answer 41), so a new install or a new meter is not "missing" for the time before it
 * collected. A meter with no known start is absent (its whole period counts). Read-only; a failed lookup returns an
 * empty map. The enabled_at list is kept for 30 seconds (it is a whole-site query).
 */
export async function measuredFrom(
  history: HistoryRepository,
  deviceIds: readonly string[],
  to: Date,
  nowMs: number = Date.now(),
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (deviceIds.length === 0) return out;
  try {
    let hit = startsCache.get(history);
    if (!hit || nowMs - hit.at > STARTS_TTL_MS) {
      const counts = await history.analogTagCounts(null);
      hit = {
        at: nowMs,
        enabled: new Map(
          counts.flatMap((c) =>
            c.enabled_at ? [[c.device_id, c.enabled_at.getTime()] as const] : [],
          ),
        ),
      };
      startsCache.set(history, hit);
    }
    const ids = [...new Set(deviceIds)];
    const firsts = new Map(
      (await history.firstAnalogSamples(ids, to)).map(
        (f) => [f.device_id, f.first_bucket.getTime()] as const,
      ),
    );
    for (const d of ids) {
      const t = Math.max(hit.enabled.get(d) ?? 0, firsts.get(d) ?? 0);
      if (t > 0) out.set(d, t);
    }
  } catch {
    return new Map();
  }
  return out;
}

/** Why a one-meter energy call threw: only a missing energy tag or a tag that is not a counter are setup reasons (owner answer 22). */
export function setupReasonOfError(message: string): MissingReason | null {
  if (/tag ".*" not found on device/.test(message)) return 'setup_no_tag';
  if (/not a counter/.test(message)) return 'setup_not_counter';
  return null;
}

/** Why a one-meter energy call came back with no device: the tag's unit is not supported (answer 22). */
export function setupReasonOfWarnings(warnings: readonly string[]): MissingReason | null {
  return warnings.some((w) => /unsupported unit/.test(w)) ? 'setup_unit' : null;
}
