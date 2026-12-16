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
