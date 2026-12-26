/**
 * Retirement dates (plan item C-4, owner decision OD-05, 2026-12-14): a retired meter (`enabled: false`) counts in
 * a total only for time BEFORE its retirement date. A retired meter with no known date is never counted (the rule
 * before OD-05, kept until the owner gives the dates).
 *
 * The window is half-open, `[from, to)`, like every other window. The date itself is not counted: a meter retired
 * at T counts the time before T. The Alarm Summary report applies the date too (owner answer 81); the alarm lists do
 * not. Trend lines are not covered here.
 */

/** What the rule needs of a device. `retiredAt` is an ISO string or a Date; absent/null = no known date. */
export interface RetirementLike {
  enabled: boolean;
  retiredAt?: string | Date | null;
}

export type RetirementShare =
  /** Live meter, or retired after the whole window: counted for the whole window. */
  | { counts: true; until: null }
  /** Retired inside the window: counted until this instant (exclusive), nothing after it. */
  | { counts: true; until: Date }
  /** Retired with no known date, or retired at or before the window start: not counted. */
  | { counts: false; until: null };

const toMs = (v: string | Date | null | undefined): number | null => {
  if (v === null || v === undefined) return null;
  const t = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

/** How much of `[from, to)` a device counts for. */
export function retirementShare(
  d: RetirementLike,
  from: Date | number,
  to: Date | number,
): RetirementShare {
  if (d.enabled) return { counts: true, until: null };
  const at = toMs(d.retiredAt);
  if (at === null) return { counts: false, until: null };
  const f = from instanceof Date ? from.getTime() : from;
  const t = to instanceof Date ? to.getTime() : to;
  if (at <= f) return { counts: false, until: null };
  if (at >= t) return { counts: true, until: null };
  return { counts: true, until: new Date(at) };
}

/**
 * Where a retired meter WITH a date is read to: its retirement date when that is before the window end, else null
 * (no cut). It may be at or before the window start, which leaves nothing to read: a meter's own view of a period
 * wholly after its date is cut too, so the pieces of a period add up to the whole. A meter with no date is never cut
 * (it keeps the old own-history view).
 */
export function retirementCutAt(
  d: RetirementLike,
  to: Date | number,
): Date | null {
  if (d.enabled) return null;
  const at = toMs(d.retiredAt);
  const t = to instanceof Date ? to.getTime() : to;
  return at !== null && at < t ? new Date(at) : null;
}

/** True when the device counts for no part of the window (the old "retired" meaning, for that window). */
export const retiredForWindow = (
  d: RetirementLike,
  from: Date | number,
  to: Date | number,
): boolean => !retirementShare(d, from, to).counts;

/** Ids of the devices that count for no part of the window. */
export function retiredIdsForWindow<T extends RetirementLike & { id: string }>(
  devices: Iterable<T>,
  from: Date | number,
  to: Date | number,
): Set<string> {
  const out = new Set<string>();
  for (const d of devices) if (retiredForWindow(d, from, to)) out.add(d.id);
  return out;
}
