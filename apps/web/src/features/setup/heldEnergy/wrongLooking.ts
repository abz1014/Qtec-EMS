import type { HeldEnergyDetail } from '@qtech-ems/contracts';

type Readings = HeldEnergyDetail['readings'];

/** The last reading before `at` that no review marked as wrong, in the same unit; -1 if there is none. */
function lastGood(readings: Readings, at: number, unit: string | null): number {
  for (let i = at - 1; i >= 0; i--)
    if (!readings[i]!.rejected && readings[i]!.unit === unit) return i;
  return -1;
}

/**
 * Which reading of the jump looks wrong: its index, or null when the figures cannot tell. It is only a mark; the
 * person decides, and a rejection is final, so it must not point at a good reading.
 *
 * The one the jump ends at, unless the counter went down to reach the earlier one and came back up to at least where
 * it was before (100, 0, 110 marks the 0). If the reading before that dip is itself above both its neighbours, it
 * may be the wrong one (a second, higher spike): then neither is marked.
 */
export function wrongLooking(readings: Readings): number | null {
  const earlier = readings.findIndex((r) => r.role === 'previous');
  const later = readings.findIndex((r) => r.role === 'current');
  if (earlier < 0 || later < 0) return null;
  const { value, unit } = readings[earlier]!;
  const before = lastGood(readings, earlier, unit);
  const dipped =
    before >= 0 &&
    value < readings[before]!.value &&
    readings[later]!.value >= readings[before]!.value;
  if (!dipped) return later;
  const older = lastGood(readings, before, unit);
  return older >= 0 && value >= readings[older]!.value ? null : earlier;
}
