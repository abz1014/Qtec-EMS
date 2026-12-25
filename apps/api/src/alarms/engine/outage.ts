/**
 * Decisions about old outages (plan item F-9b). Pure: no Nest, DB or clock. Each one reads only what is stored or
 * what the replay found, never the live readings, which may arrive before or after the recheck.
 */
import { isActiveState, type InstanceSnapshot } from './state';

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
 * readings, not by the recorded data), or ended by housekeeping or by the end of a recheck window (`clearReason`).
 * A warning raised to alarm level did end as a row; the alarm that took over is a member of its own.
 */
export function recordedEnd(
  row: { startedAt: Date; clearedAt: Date | null; detail?: Record<string, unknown> | null },
  notAfter: number,
): number | null {
  const at = row.clearedAt?.getTime();
  if (at === undefined || at > notAfter || at < row.startedAt.getTime()) return null;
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
