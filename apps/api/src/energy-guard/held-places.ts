/**
 * Held readings at places with replaced meters (plan item F-11, R5-5): each meter counts for its place only for its
 * own time there. A jump is in that time when it overlaps it: the energy of a jump is spread over the minutes between
 * its two readings, so the minutes on either side of a change count for the meter that was at the place then.
 */
import { placeSegments, type PlaceLink } from '@qtech-ems/contracts';

/** The time of one linked meter at its place, `[from, to)`. */
export interface MeterTime {
  deviceId: string;
  /** The current meter of the place. */
  placeId: string;
  siteId: string;
  nodeId: string;
  /** null = no link starts it. */
  from: Date | null;
  /** null = no link ends it: the current meter. */
  to: Date | null;
}

export type PlaceLinkAt = PlaceLink & { siteId: string; nodeId: string };

const START = 0;
/** Later than any reading. */
const END = Date.UTC(9999, 0, 1);

/** Every linked meter's time at its place; none without links. */
export function meterTimes(links: readonly PlaceLinkAt[]): Map<string, MeterTime> {
  const live = links.filter((l) => !l.undoneAt);
  const ended = new Set(live.map((l) => l.oldDeviceId));
  const out = new Map<string, MeterTime>();
  for (const l of live) {
    const placeId = l.newDeviceId;
    if (ended.has(placeId)) continue;
    // the newest meter is taken as in service: its retirement is applied where it always was
    const inService = new Map([[placeId, { enabled: true, retiredAt: null }]]);
    for (const p of placeSegments(placeId, live, inService, START, END)) {
      out.set(p.deviceId, {
        deviceId: p.deviceId,
        placeId,
        siteId: l.siteId,
        nodeId: l.nodeId,
        from: p.from.getTime() === START ? null : p.from,
        to: p.to.getTime() === END ? null : p.to,
      });
    }
  }
  return out;
}

/**
 * A jump ending within the minute that a meter starts has no minute in its time. The same rule stands in `list` and
 * `heldInPeriod` (pg-energy-review.repositories.ts) and in `inScope` (web, HeldEnergyNote.tsx).
 */
export const inMeterTime = (m: MeterTime, prev: Date, cur: Date): boolean =>
  (m.from === null || Math.floor(cur.getTime() / 60_000) * 60_000 > m.from.getTime()) &&
  (m.to === null || prev < m.to);

/** The meters that were before an asked place and are not asked themselves. */
export function earlierMeters(
  times: ReadonlyMap<string, MeterTime>,
  asked: readonly string[],
): MeterTime[] {
  const ids = new Set(asked);
  return [...times.values()].filter((m) => ids.has(m.placeId) && !ids.has(m.deviceId));
}
