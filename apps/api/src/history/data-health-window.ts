/**
 * Data health only measures time the system has actually been collecting. A window that reaches back before a
 * meter's first reading would count the empty time before collection started as "missing" and report a false
 * low value on a new install (or a meter that has just been added).
 */
const MINUTE_MS = 60_000;

/** Less collected history than this (or than the whole window, if that is shorter) is "collecting", not a percentage. */
export const MIN_HISTORY_MINUTES = 10;

/** Whole minute boundaries m*60000 with from <= m < to. */
export function minutesInRange(from: Date, to: Date): number {
  const first = Math.ceil(from.getTime() / MINUTE_MS);
  const last = Math.ceil(to.getTime() / MINUTE_MS) - 1;
  return Math.max(0, last - first + 1);
}

export interface DeviceWindow {
  /** Minutes this meter is measured over: the window clipped to start at its first reading. */
  minutes: number;
  /** True when too little history exists to judge (no percentage, no alarm). */
  collecting: boolean;
}

/**
 * Per-meter measured window for [from, to).
 * - `first` is the meter's first reading time (null = it never had one).
 * - `siteFirst` is the earliest first reading among all meters in scope (null = no meter has ever reported).
 * Rules: nobody has reported yet, or the scope as a whole has under 10 minutes of history -> everyone is collecting.
 * Otherwise a meter with a first reading is measured from max(from, first); under 10 minutes of its own history is
 * collecting. A meter that never reported in a scope that has been collecting is measured over the full window
 * (it counts as 0 %, the same as before).
 */
export function deviceWindow(
  from: Date,
  to: Date,
  first: Date | null | undefined,
  siteFirst: Date | null,
): DeviceWindow {
  const full = minutesInRange(from, to);
  const need = Math.min(MIN_HISTORY_MINUTES, full);
  const clip = (t: Date) => minutesInRange(t > from ? t : from, to);
  if (siteFirst === null || clip(siteFirst) < need) return { minutes: 0, collecting: true };
  if (!first) return { minutes: full, collecting: false };
  const minutes = clip(first);
  return minutes < need ? { minutes, collecting: true } : { minutes, collecting: false };
}

export function earliest(dates: Iterable<Date>): Date | null {
  let best: Date | null = null;
  for (const d of dates) if (best === null || d < best) best = d;
  return best;
}
