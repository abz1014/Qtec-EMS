import type { HeldEnergyDetail } from '@qtech-ems/contracts';

type Readings = HeldEnergyDetail['readings'];

/** The jump in its surroundings: only readings in the unit of the jump that no decision marked as wrong. */
function around(readings: Readings) {
  const earlier = readings.findIndex((r) => r.role === 'previous');
  const later = readings.findIndex((r) => r.role === 'current');
  if (earlier < 0 || later < 0) return null;
  const good = (r: Readings[number]) => !r.rejected && r.unit === readings[earlier]!.unit;
  const before = readings.slice(0, earlier).filter(good);
  const after = readings.slice(later + 1).filter(good);
  const low = readings[earlier]!.value;
  // D: the last reading before the jump that is higher than the earlier one
  let d = -1;
  for (let i = before.length - 1; i >= 0 && d < 0; i--) if (before[i]!.value > low) d = i;
  return { earlier, later, low, high: readings[later]!.value, before, after, d };
}

/**
 * Which reading of the jump looks wrong: its index, or null when the figures cannot tell. A rejection is final, so
 * it says nothing rather than point at a good reading.
 *
 * The counter came back to where it was before (the later reading reaches D or more): the earlier one, unless it is
 * not a dip (a reading before D is at or below it) or the later one does not hold. Otherwise: the later one, only if
 * the counter falls back below it, though not below the earlier one.
 */
export function wrongLooking(readings: Readings): number | null {
  const j = around(readings);
  if (!j) return null;
  const next = j.after[0];
  const fallsBack = !!next && next.value < j.high;
  if (j.d >= 0 && j.high >= j.before[j.d]!.value) {
    const noDip = j.before.slice(0, j.d).some((r) => r.value <= j.low);
    return noDip || fallsBack ? null : j.earlier;
  }
  return fallsBack && next.value >= j.low ? j.later : null;
}

/** Nothing is marked and the counter stays at a new level: every reading after the jump is at or above the later one. */
export function stayedUp(readings: Readings): boolean {
  const j = around(readings);
  if (!j || wrongLooking(readings) !== null || j.after.length === 0) return false;
  // a later reading that reaches D is no new level
  if (j.d >= 0 && j.high >= j.before[j.d]!.value) return false;
  return j.after.every((r) => r.value >= j.high);
}
