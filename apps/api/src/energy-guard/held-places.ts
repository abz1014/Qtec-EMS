/**
 * Held readings at places with replaced meters (plan item F-11, R5-5): each meter counts for its place only for its
 * own time there. A jump is in that time when it began in it, as energy is counted (the step from one reading to the
 * next belongs to the minute of the earlier reading).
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

export const inMeterTime = (m: MeterTime, at: Date): boolean =>
  (m.from === null || at >= m.from) && (m.to === null || at < m.to);

/** The meters that were before an asked place and are not asked themselves. */
export function earlierMeters(
  times: ReadonlyMap<string, MeterTime>,
  asked: readonly string[],
): MeterTime[] {
  const ids = new Set(asked);
  return [...times.values()].filter((m) => ids.has(m.placeId) && !ids.has(m.deviceId));
}
