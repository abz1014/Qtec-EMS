import {
  placeCuts,
  placeSegments,
  type PlaceLink,
  type RetirementLike,
} from '@qtech-ems/contracts';
import type { StatsSource } from './stats.repository';

const HOUR = 3_600_000;

/** One read of one meter for a place with replaced meters (F-11, R5-3). */
export interface PlacePiece {
  deviceId: string;
  from: Date;
  to: Date;
  source: StatsSource;
}

/**
 * What to read for `deviceId` over `[from, to)`. Minute rows up to `minuteSpanMs` of what there is to read, else hour
 * rows, as for one meter. Hour rows would let a meter's readings from before it took over, or after it gave way,
 * into the maximum, so the part of an hour next to a change is read from the minute rows. Every other edge is read as
 * it is for a meter without a link.
 */
export function placePieces(
  deviceId: string,
  meter: RetirementLike,
  links: readonly PlaceLink[],
  from: Date,
  to: Date,
  minuteSpanMs: number,
): { source: StatsSource; pieces: PlacePiece[] } {
  const parts = placeSegments(deviceId, links, new Map([[deviceId, meter]]), from, to);
  const end = parts.at(-1)?.to ?? from;
  const source: StatsSource = end.getTime() - from.getTime() <= minuteSpanMs ? '1m' : '1h';
  const changes = new Set(placeCuts(links));
  const cutInHour = (t: number) => changes.has(t) && t % HOUR !== 0;
  const out: PlacePiece[] = [];
  const add = (id: string, a: number, b: number, s: StatsSource) => {
    if (b > a) out.push({ deviceId: id, from: new Date(a), to: new Date(b), source: s });
  };
  for (const part of parts) {
    let a = part.from.getTime();
    let b = part.to.getTime();
    if (source === '1h') {
      const head = cutInHour(a);
      if (head) {
        const next = Math.min(Math.ceil(a / HOUR) * HOUR, b);
        add(part.deviceId, a, next, '1m');
        a = next;
      }
      if (cutInHour(b)) {
        const hour = Math.floor(b / HOUR) * HOUR;
        add(part.deviceId, head ? Math.max(hour, a) : hour, b, '1m');
        b = hour;
      }
    }
    add(part.deviceId, a, b, source);
  }
  return { source, pieces: out };
}

const POWER = /^([kM]?)(W|var|VA)$/;
const SCALE: Record<string, number> = { '': 1, k: 1000, M: 1_000_000 };

/** What to multiply a value in unit `from` by to get unit `to`; null when the two cannot be compared. */
export function unitFactor(from: string | null, to: string | null): number | null {
  if (from === to) return 1;
  const a = POWER.exec(from ?? '');
  const b = POWER.exec(to ?? '');
  return a && b && a[2] === b[2] ? SCALE[a[1]!]! / SCALE[b[1]!]! : null;
}
