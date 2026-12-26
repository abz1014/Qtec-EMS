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

const live = (links: Iterable<PlaceLink>): PlaceLink[] =>
  [...links].filter((l) => !l.undoneAt);

/** Every instant at which the meter at some place changes: the ends and the starts of the links, oldest first. */
export function placeCuts(links: Iterable<PlaceLink>): number[] {
  const all = live(links).flatMap((l) => [ms(l.oldEndAt), ms(l.newStartAt)]);
  return [...new Set(all)].sort((a, b) => a - b);
}

/** The meters that were at the place of `deviceId` before it, newest first. */
export function metersBefore(
  deviceId: string,
  links: Iterable<PlaceLink>,
): string[] {
  const startedBy = new Map(live(links).map((l) => [l.newDeviceId, l]));
  const out: string[] = [];
  let link = startedBy.get(deviceId);
  while (
    link &&
    link.oldDeviceId !== deviceId &&
    !out.includes(link.oldDeviceId)
  ) {
    out.push(link.oldDeviceId);
    link = startedBy.get(link.oldDeviceId);
  }
  return out;
}

/** True when `t` lies between two meters of the place whose current meter is `deviceId`: no meter was there. */
export function inPlaceGap(
  deviceId: string,
  links: Iterable<PlaceLink>,
  t: number,
): boolean {
  const list = live(links);
  const chain = new Set([deviceId, ...metersBefore(deviceId, list)]);
  return list.some(
    (l) =>
      chain.has(l.newDeviceId) && t >= ms(l.oldEndAt) && t < ms(l.newStartAt),
  );
}

export interface PlacesAt<N> {
  /** The tree with, at every place, the meter that was there. */
  nodes: N[];
  /** Old meters now standing at a place: in service there, whatever their own record says. */
  standing: string[];
  /** Current meters whose place has no meter in this time (between two): still expected, and not measured. */
  gaps: string[];
}

/**
 * The tree as it was in `[from, to)`, a window that holds none of `placeCuts(links)` and none of the retirement
 * dates. A meter node holds the newest meter of its place; a node whose meter no link leads to is left as it is.
 * Without links the same nodes come back.
 */
export function nodesAt<N extends { kind: string; deviceId?: string | null }>(
  nodes: readonly N[],
  links: Iterable<PlaceLink>,
  retirement: ReadonlyMap<string, RetirementLike>,
  from: number,
  to: number,
): PlacesAt<N> {
  const list = live(links);
  const ended = new Set(list.map((l) => l.oldDeviceId));
  const current = new Set(
    list.map((l) => l.newDeviceId).filter((d) => !ended.has(d)),
  );
  const standing: string[] = [];
  const gaps: string[] = [];
  const out = nodes.map((n) => {
    const id = n.kind === "meter" ? n.deviceId : null;
    if (!id || !current.has(id)) return n;
    const there = placeSegments(id, list, retirement, from, to)[0]?.deviceId;
    if (there === undefined) {
      if (inPlaceGap(id, list, from)) gaps.push(id);
      return n;
    }
    if (there === id) return n;
    standing.push(there);
    return { ...n, deviceId: there };
  });
  return { nodes: out, standing, gaps };
}
