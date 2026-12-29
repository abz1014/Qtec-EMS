import { MAX_HOUR_SPAN_MS } from '../history/dto';

const HOUR_MS = 3_600_000;

/**
 * Cuts [from, to) into windows of at most 62 days (the hour-grain limit) that tile it exactly once.
 *
 * The energy SQL (ems_energy, grain hour) returns every hour bucket from the hour holding the window start
 * up to the last bucket that starts before the window end, so an hour that straddles a window edge is
 * returned whole by BOTH neighbours. Every inner cut is therefore placed on a whole hour: the next window
 * then starts exactly on an hour bucket and no hour is returned twice. Only the outer edges (from, to) may
 * be off the hour, as in a single query.
 */
export function hourChunks(from: number, to: number): { s: number; e: number }[] {
  const out: { s: number; e: number }[] = [];
  for (let s = from; s < to;) {
    // the rest fits in one window: keep it whole; otherwise cut on the last whole hour within 62 days
    const e =
      to - s <= MAX_HOUR_SPAN_MS ? to : Math.floor((s + MAX_HOUR_SPAN_MS) / HOUR_MS) * HOUR_MS;
    out.push({ s, e });
    s = e;
  }
  return out;
}

/**
 * [from, to) with the part hour before an off-hour `to` on its own, for a maximum read: hour rows would take the whole
 * hour, readings after `to` included; a piece inside one hour is read from the minute rows (as at a change of meter).
 */
export function splitPartHour(from: number, to: number): { s: number; e: number }[] {
  const hour = Math.floor(to / 3_600_000) * 3_600_000;
  return hour > from && hour < to
    ? [
        { s: from, e: hour },
        { s: hour, e: to },
      ]
    : [{ s: from, e: to }];
}

/** The entries of two reads of one meter as one: per key the higher maximum. */
export function highestPerKey<T extends { key: string; max: number | null }>(reads: T[][]): T[] {
  const [first, ...rest] = reads;
  return (first ?? []).map((e) =>
    rest
      .flatMap((r) => r.filter((x) => x.key === e.key))
      .reduce((a, b) => (b.max !== null && (a.max === null || b.max > a.max) ? b : a), e),
  );
}
