/**
 * Replaced meters (plan item F-11, R5; owner answers Q7, 82 and 92, and items 58 and 59 of 2026-12-24, provisional):
 * which meter counted at a place, from when to when. Every reader is to use this one function; no reader writes its
 * own version.
 *
 * The meaning of the id asked for:
 * - the CURRENT meter of a place (the newest of a chain) means the place with its history;
 * - an OLD meter means only that meter, for the time it was at the place.
 *
 * Every window is half-open, `[from, to)`. A link that is not undone ends its old meter at `oldEndAt`, whatever
 * that meter's own retirement date says (also none, or the meter switched on again), and starts its new meter at
 * `newStartAt`. The retirement rule (./retirement) applies only to a meter that no link ends. Time between two
 * meters is in no part.
 */
import { retirementShare, type RetirementLike } from "./retirement";

export interface PlaceLink {
  oldDeviceId: string;
  newDeviceId: string;
  oldEndAt: string | Date;
  newStartAt: string | Date;
  /** Set = the link was undone and is ignored. */
  undoneAt?: string | Date | null;
}

export interface PlaceSegment {
  deviceId: string;
  from: Date;
  to: Date;
}

const ms = (v: string | Date | number): number =>
  typeof v === "string" ? Date.parse(v) : Number(v);

/**
 * The (meter, from, to) parts of `[from, to)` for `deviceId`, in time order, never overlapping and never empty.
 *
 * `retirement` holds the meters the caller knows. A meter that is not in it and that no link ends counts for
 * nothing.
 */
export function placeSegments(
  deviceId: string,
  links: Iterable<PlaceLink>,
  retirement: ReadonlyMap<string, RetirementLike>,
  from: Date | number,
  to: Date | number,
): PlaceSegment[] {
  const endedBy = new Map<string, PlaceLink>();
  const startedBy = new Map<string, PlaceLink>();
  for (const l of links) {
    if (l.undoneAt) continue;
    endedBy.set(l.oldDeviceId, l);
    startedBy.set(l.newDeviceId, l);
  }
  const start = ms(from);
  const end = ms(to);

  // the meters asked for, newest first
  const chain = [deviceId];
  if (!endedBy.has(deviceId)) {
    const seen = new Set(chain);
    let link = startedBy.get(deviceId);
    while (link && !seen.has(link.oldDeviceId)) {
      chain.push(link.oldDeviceId);
      seen.add(link.oldDeviceId);
      link = startedBy.get(link.oldDeviceId);
    }
  }

  const out: PlaceSegment[] = [];
  // nothing may start before the end of the meter before it, so parts never overlap
  let floor = start;
  for (let i = chain.length - 1; i >= 0; i--) {
    const id = chain[i]!;
    const incoming = startedBy.get(id);
    const outgoing = endedBy.get(id);
    const a = Math.max(floor, incoming ? ms(incoming.newStartAt) : start);
    let b = end;
    if (outgoing) {
      b = Math.min(end, ms(outgoing.oldEndAt));
    } else {
      const meter = retirement.get(id);
      const share = meter && retirementShare(meter, a, end);
      if (!share?.counts) continue;
      if (share.until) b = share.until.getTime();
    }
    if (b <= a) continue;
    out.push({ deviceId: id, from: new Date(a), to: new Date(b) });
    floor = b;
  }
  return out;
}
