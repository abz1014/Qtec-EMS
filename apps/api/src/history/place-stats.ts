import {
  DEMAND_REGISTER_KEYS,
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

const KW: Record<string, number> = { kW: 1, kw: 1, W: 0.001, w: 0.001, MW: 1000, mw: 1000 };
/** As cost.service `toKw`: a value without a unit is kW; null for another unit. */
export const demandFactor = (unit: string | null): number | null =>
  unit === null ? 1 : (KW[unit] ?? null);

export interface DemandEntry {
  key: string;
  unit: string | null;
  max: number | null;
  maxAt: string | null;
  min?: number | null;
  minAt?: string | null;
  avg?: number | null;
}

/**
 * The demand value of a place with replaced meters: each meter's own best register first (the first of `DEMAND_REGISTER_KEYS`
 * it has a value for), then the highest of the meters. Joining the parts register by register would hide a meter
 * without a register behind the register of the other one. (Provisional, to be confirmed by the owner.)
 */
export class PlaceDemand {
  private readonly meters = new Map<string, Map<string, { kw: number; at: string | null }>>();

  add(deviceId: string, key: string, unit: string | null, max: number | null, at: string | null) {
    const f = demandFactor(unit);
    if (max === null || f === null) return;
    const own = this.meters.get(deviceId) ?? new Map<string, { kw: number; at: string | null }>();
    this.meters.set(deviceId, own);
    const sofar = own.get(key);
    const kw = max * f;
    if (!sofar || kw > sofar.kw || (kw === sofar.kw && (at ?? '') < (sofar.at ?? '')))
      own.set(key, { kw, at });
  }

  /** Writes the value into the entry that is taken for the demand: the first in order with a usable maximum. */
  apply(entries: DemandEntry[]): void {
    let best: { key: string; kw: number; at: string | null } | undefined;
    for (const own of this.meters.values()) {
      const key = DEMAND_REGISTER_KEYS.find((k) => own.has(k));
      if (!key) continue;
      const v = own.get(key)!;
      if (!best || v.kw > best.kw || (v.kw === best.kw && (v.at ?? '') < (best.at ?? '')))
        best = { key, ...v };
    }
    if (!best) return;
    let entry = DEMAND_REGISTER_KEYS.map((k) => entries.find((e) => e.key === k)).find(
      (e) => e && e.max !== null && demandFactor(e.unit) !== null,
    );
    if (!entry) {
      // the answer's unit is that of the newest meter, which may be no power unit or hold no value: the best value's
      // own entry is then given in kW, and its other figures, which were in that unit, are dropped
      entry = entries.find((e) => e.key === best.key)!;
      entry.unit = 'kW';
      if ('min' in entry) Object.assign(entry, { min: null, minAt: null, avg: null });
    }
    entry.max = best.kw / demandFactor(entry.unit)!;
    entry.maxAt = best.at;
  }
}

export const isDemandRead = (keys: readonly string[]): boolean =>
  keys.length === DEMAND_REGISTER_KEYS.length &&
  DEMAND_REGISTER_KEYS.every((k, i) => keys[i] === k);

const POWER = /^([kM]?)(W|var|VA)$/;
const SCALE: Record<string, number> = { '': 1, k: 1000, M: 1_000_000 };

/** What to multiply a value in unit `from` by to get unit `to`; null when the two cannot be compared. */
export function unitFactor(from: string | null, to: string | null): number | null {
  if (from === to) return 1;
  const a = POWER.exec(from ?? '');
  const b = POWER.exec(to ?? '');
  return a && b && a[2] === b[2] ? SCALE[a[1]!]! / SCALE[b[1]!]! : null;
}
