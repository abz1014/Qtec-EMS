/**
 * Alarm catch-up planner and replay (plan item D-3). Pure: no Nest, DB or clock.
 *
 * While the API is down nothing evaluates the alarm rules. At the next start the host replays the stored 1-minute
 * history of the outage through a SECOND `AlarmEngineCore` (same rules, same device info, restored with the same
 * open alarms as the live engine), so the alarm logic itself is exactly the live code: only the clock and the
 * source of the readings differ. The replay core's output is then applied by the host like any engine output.
 *
 * What is replayed: threshold-type rules (`CATCHUP_TYPES`, owner answer 62). What is skipped, and why, is listed in
 * `SKIPPED_REASON`.
 *
 * A stored minute carries its average, lowest and highest reading. Which one a limit is checked against is decided
 * by the evaluators (`extremeFor`, owner answer 30). Delays are counted in whole minutes (`wholeMinutes`); a found
 * alarm is stamped with the start of the last minute its delay needed (`replayDelayS`, from answer 32).
 */
import type { AlarmEngineCore } from './engine';
import { tagFamily } from './derived';
import {
  tagsOf,
  type EngineOutput,
  type EngineRule,
  type RuleType,
  type ValueDelta,
} from './state';

/** Longest outage replayed. A longer one is cut to its LAST `CATCHUP_CAP_MS` and the host says so. */
export const CATCHUP_CAP_MS = 24 * 3600 * 1000;
/** Width of a `sample_1m` bucket. */
export const BUCKET_MS = 60_000;
/** Replay clock step. The live host ticks every second; delays (on/off) are counted in this step. */
export const REPLAY_TICK_MS = 1000;
/** History is read and replayed this much at a time (bounds memory). */
export const REPLAY_CHUNK_MS = 3600 * 1000;

/** Rule types a replay from `sample_1m` evaluates: the threshold rules (owner answer 62). */
export const CATCHUP_TYPES: ReadonlySet<RuleType> = new Set<RuleType>([
  'threshold',
  'derived_threshold',
  'demand_mdi',
]);

/** Why a rule type is not replayed (shown in the log of every catch-up). */
export const SKIPPED_REASON: Partial<Record<RuleType, string>> = {
  pf_min: 'left out by the owner: sign flips can give false alarms',
  rate_of_change: 'needs sub-minute readings, history has 1-minute buckets',
  stale: 'needs the age of live readings',
  comm_loss: 'needs live device status',
  data_health: 'checked on its own 5-minute schedule',
  counter_reset: 'reads collector events, not history',
  system: 'built-in checks of the live service',
};

/**
 * Minute data cannot show less than a minute: a delay is rounded up to whole minutes. Owner answer 31 covers only
 * delays under 60 s (up to 1 minute); longer ones are rounded the same way here.
 */
export function wholeMinutes(delayS: number): number {
  return Math.ceil(delayS / (BUCKET_MS / 1000)) * (BUCKET_MS / 1000);
}

/**
 * The delay a replay core counts. A delay needs `wholeMinutes` of minutes that show the condition; the alarm is
 * decided when the readings of the last of them arrive and stamped with that minute's start ("start of the minute",
 * owner answer 32), so the replay counts one minute less: 30 s and 60 s count as 0, 150 s as 120 s. The clear delay
 * the same way.
 */
function replayDelayS(delayS: number): number {
  return delayS > 0 ? wholeMinutes(delayS) - BUCKET_MS / 1000 : 0;
}

export interface RulePartition {
  /** Copies with their delays as a replay counts them (`replayDelayS`): for the replay core only. */
  replayable: EngineRule[];
  /** Enabled rules left out, counted by type. */
  skipped: Map<RuleType, number>;
}

/** A threshold rule on a power-factor reading (`pf_total`, a phase PF). */
function isPfLimit(r: EngineRule): boolean {
  return (
    r.type === 'threshold' &&
    [r.tagKey, ...(r.phaseTagKeys ?? [])].some((t) => tagFamily(t) === 'pf')
  );
}

export function partitionRules(rules: Iterable<EngineRule>): RulePartition {
  const replayable: EngineRule[] = [];
  const skipped = new Map<RuleType, number>();
  for (const r of rules) {
    if (!r.enabled) continue;
    // owner answer 33 leaves power-factor rules out, also a limit a user put on a PF reading
    const type: RuleType = isPfLimit(r) ? 'pf_min' : r.type;
    if (CATCHUP_TYPES.has(type))
      replayable.push({
        ...r,
        delayOnS: replayDelayS(r.delayOnS),
        delayOffS: replayDelayS(r.delayOffS),
        delayed: { on: r.delayOnS > 0, off: r.delayOffS > 0 },
      });
    else skipped.set(type, (skipped.get(type) ?? 0) + 1);
  }
  return { replayable, skipped };
}

export interface CatchUpWindow {
  /** First bucket replayed (a whole minute). */
  fromMs: number;
  /** End (exclusive): the start of the minute `now` is in. Buckets before it are complete. */
  toMs: number;
  /** The whole outage as the heartbeat shows it (from the last sign of life to `now`). */
  gapMs: number;
  /** The outage was longer than the cap: the older part is not replayed. */
  truncated: boolean;
  /** The window that holds the fresh gap (the one ending at this start); only it continues from the open alarms. */
  newest?: boolean;
}

/**
 * The window to replay, or null when there is nothing to do. `lastAliveMs` is the last heartbeat of the previous run
 * (null on a first start or an upgrade: no catch-up, the history of a system that was never watched is not alarms).
 * It starts at the first whole minute AFTER the last sign of life: the minute the service stopped in was evaluated
 * live up to the stop, replaying it could raise a second row for the same breach.
 */
export function planWindow(
  lastAliveMs: number | null,
  nowMs: number,
  capMs: number = CATCHUP_CAP_MS,
): CatchUpWindow | null {
  if (lastAliveMs === null || !Number.isFinite(lastAliveMs) || lastAliveMs >= nowMs) return null;
  const toMs = Math.floor(nowMs / BUCKET_MS) * BUCKET_MS;
  const natural = Math.ceil(lastAliveMs / BUCKET_MS) * BUCKET_MS;
  const capFrom = toMs - Math.floor(capMs / BUCKET_MS) * BUCKET_MS;
  const fromMs = Math.max(natural, capFrom);
  if (fromMs >= toMs) return null;
  return { fromMs, toMs, gapMs: nowMs - lastAliveMs, truncated: natural < capFrom };
}

/** Every (device, tag) a set of rules reads, from the rule's own tag list (pseudo tags `@...` excluded). */
export function readPairs(rules: readonly EngineRule[]): { deviceId: string; tagKey: string }[] {
  const seen = new Set<string>();
  const out: { deviceId: string; tagKey: string }[] = [];
  for (const r of rules) {
    const devices = new Set<string>(r.deviceIds);
    if (r.type === 'demand_mdi') for (const d of r.sumDeviceIds ?? []) devices.add(d);
    for (const t of tagsOf(r)) {
      if (t.startsWith('@')) continue;
      for (const d of devices) {
        const k = `${d}|${t}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ deviceId: d, tagKey: t });
      }
    }
  }
  return out;
}

/** One stored minute of one tag. */
export interface BucketRow {
  bucketMs: number;
  deviceId: string;
  tagKey: string;
  /** Average of the good readings of the minute; null when there was none. */
  avg: number | null;
  /** Lowest and highest good reading of the minute (null with `avg`); without them the average stands in. */
  min?: number | null;
  max?: number | null;
  /** 0 good, 2 comm_fail, 3 bad_value, 4 config_error. */
  quality: number;
}

export type FetchBuckets = (fromMs: number, toMs: number) => Promise<BucketRow[]>;

/**
 * Drives `core` through the window: every second a tick, every minute the stored readings of that minute (average,
 * lowest and highest of the good readings, stamped with the start of the minute). A tag without a stored row for a
 * minute it had one before is fed as a bad reading, so a value held over a hole in the history can never raise or
 * clear anything (bad data holds the state, and a running delay starts again). `onOutput` gets every non-empty
 * output in order. `core` must be a core of its own: it stays in replay mode.
 * A window with `newest: false` is an old one: what is still on at its end is closed there (`endFoundAlarms`).
 */
export async function replayWindow(
  core: AlarmEngineCore,
  win: Pick<CatchUpWindow, 'fromMs' | 'toMs' | 'newest'>,
  pairs: readonly { deviceId: string; tagKey: string }[],
  fetch: FetchBuckets,
  onOutput: (out: EngineOutput) => void,
): Promise<{ buckets: number; rows: number }> {
  const emit = (out: EngineOutput): void => {
    if (out.commands.length > 0 || out.frames.length > 0) onOutput(out);
  };
  core.startMinuteReplay();
  let pos = win.fromMs;
  const advance = (to: number): void => {
    while (pos + REPLAY_TICK_MS <= to) {
      pos += REPLAY_TICK_MS;
      emit(core.tick(pos));
    }
  };
  /** Last state of each pair: absent = never fed, true = last fed as bad. */
  const lastBad = new Map<string, boolean>();
  let buckets = 0;
  let rows = 0;
  for (let cf = win.fromMs; cf < win.toMs; cf += REPLAY_CHUNK_MS) {
    const ct = Math.min(cf + REPLAY_CHUNK_MS, win.toMs);
    const got = await fetch(cf, ct);
    rows += got.length;
    const byBucket = new Map<number, Map<string, BucketRow>>();
    for (const r of got) {
      let m = byBucket.get(r.bucketMs);
      if (!m) byBucket.set(r.bucketMs, (m = new Map()));
      m.set(`${r.deviceId}|${r.tagKey}`, r);
    }
    for (let b = cf; b < ct; b += BUCKET_MS) {
      const have = byBucket.get(b);
      const deltas: ValueDelta[] = [];
      for (const p of pairs) {
        const k = `${p.deviceId}|${p.tagKey}`;
        const r = have?.get(k);
        if (r) {
          const good = r.avg !== null && Number.isFinite(r.avg);
          lastBad.set(k, !good);
          deltas.push({
            deviceId: p.deviceId,
            tagKey: p.tagKey,
            v: good ? r.avg : null,
            q: good ? 0 : r.quality === 0 ? 2 : r.quality,
            t: b,
            min: good ? r.min : null,
            max: good ? r.max : null,
          });
        } else if (lastBad.get(k) === false) {
          lastBad.set(k, true);
          deltas.push({ deviceId: p.deviceId, tagKey: p.tagKey, v: null, q: 2, t: b });
        }
      }
      // no tick on the minute's start before its readings: a delay is decided on them, never on the minute before
      advance(b - REPLAY_TICK_MS);
      if (deltas.length > 0) {
        buckets += 1;
        emit(core.ingest(deltas, b));
      }
    }
  }
  advance(win.toMs - REPLAY_TICK_MS);
  if (win.newest === false) emit(core.endFoundAlarms(win.toMs));
  return { buckets, rows };
}
