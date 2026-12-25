/**
 * Decisions about old outages (plan item F-9b). Pure: no Nest, DB or clock. Each one reads only what is stored or
 * what the replay found, never the live readings, which may arrive before or after the recheck.
 */
import { BUCKET_MS, type BucketRow } from './catchup';
import { isActiveState, type InstanceSnapshot } from './state';

/** An end read from stored minutes is real only if no more than this many minutes are missing before it. */
export const MAX_MISSING_MIN = 2;

/**
 * Which minutes of each reading the history has (a good value), kept as the holes between them. Feed it the stored
 * minutes in time order. A first normal minute after a hole says nothing about when the alarm ended (owner answer
 * 196: the real end from the data, otherwise approximate).
 */
export class SeenMinutes {
  /**
   * Alarms (engine key) that were on at the window's start although the stored minutes before it already show them
   * ended: the live readings were missing while the service ran. Value = the latest end still "at the start".
   */
  readonly offBefore = new Map<string, number>();
  private readonly last = new Map<string, number>();
  /** `[first missing minute, next good minute)` of runs longer than `MAX_MISSING_MIN`. */
  private readonly holes = new Map<string, [number, number][]>();

  add(rows: readonly BucketRow[]): void {
    for (const r of [...rows].sort((a, b) => a.bucketMs - b.bucketMs)) {
      if (r.avg === null || !Number.isFinite(r.avg)) continue;
      const k = `${r.deviceId}|${r.tagKey}`;
      const prev = this.last.get(k);
      const from = prev === undefined ? -Infinity : prev + BUCKET_MS;
      if (r.bucketMs - from > MAX_MISSING_MIN * BUCKET_MS) {
        const list = this.holes.get(k) ?? [];
        list.push([from, r.bucketMs]);
        this.holes.set(k, list);
      }
      this.last.set(k, r.bucketMs);
    }
  }

  /**
   * Every reading is there up to `at`, from the minutes before the `offMinutes` normal ones that ended the alarm.
   * A reading the history never had at all (a phase the meter does not send) is not asked for.
   */
  before(
    pairs: readonly { deviceId: string; tagKey: string }[],
    at: number,
    offMinutes: number,
  ): boolean {
    const since = at - (offMinutes + MAX_MISSING_MIN) * BUCKET_MS;
    const known = pairs.map((p) => `${p.deviceId}|${p.tagKey}`).filter((k) => this.last.has(k));
    return (
      known.length > 0 &&
      known.every((k) => {
        const tail: [number, number] = [this.last.get(k)! + BUCKET_MS, Infinity];
        return [...(this.holes.get(k) ?? []), tail].every(
          ([s, e]) => Math.min(e, at) - Math.max(s, since) <= MAX_MISSING_MIN * BUCKET_MS,
        );
      })
    );
  }
}

/**
 * Owner answer 182: an alarm that was open before the window, ended inside it and came back. Only then does the data
 * give both real times; an alarm that never ended, or ended and was not seen to come back, stays as it is.
 */
export function endedAndCameBack(
  after: Pick<InstanceSnapshot, 'state' | 'startedAt'>,
  fromMs: number,
): boolean {
  return isActiveState(after.state) && after.startedAt !== null && after.startedAt >= fromMs;
}

/**
 * The real end written on an alarm row, or null: not ended by `notAfter` (the restart: a later clear is by live
 * readings, not by the recorded data), or ended by housekeeping or by the end of a recheck window (`clearReason`),
 * or written by a recheck that did not see the minutes before it (`endNotSeen`: after a hole, or at the cut of a
 * window longer than 24 hours). The mark is on the row, so a later start reads the same answer.
 * A warning raised to alarm level did end as a row; the alarm that took over is a member of its own.
 */
export function recordedEnd(
  row: { startedAt: Date; clearedAt: Date | null; detail?: Record<string, unknown> | null },
  notAfter: number,
): number | null {
  const at = row.clearedAt?.getTime();
  if (at === undefined || at > notAfter || at < row.startedAt.getTime()) return null;
  if (row.detail?.['endNotSeen'] === true) return null;
  const reason = row.detail?.['clearReason'];
  return typeof reason === 'string' && reason !== 'raised_to_alarm' ? null : at;
}

/**
 * Owner answers 196 and 201: an incident open at the stop ends when its last alarm really ended. When that cannot be
 * told for every one of its alarms (`null`), or the end would lie before the incident began, it ends at the restart,
 * marked as approximate.
 */
export function incidentEnd(
  ends: readonly (number | null)[],
  restartAt: number,
  startedAt: number,
): { endedAt: number; approximate: boolean } {
  const known = ends.filter((e): e is number => e !== null);
  const last = Math.max(...known);
  return ends.length > 0 && known.length === ends.length && last >= startedAt
    ? { endedAt: last, approximate: false }
    : { endedAt: Math.max(restartAt, startedAt), approximate: true };
}
