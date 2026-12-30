/**
 * The one mock energy series. Every mock endpoint that reports energy (/energy, /energy/nodes, the
 * energy balance and /overview today_kwh) reads `energyWh`, so the same quantity is the same number
 * on every page. Deterministic apart from "now".
 *
 * Physics: the three feeder loads (11, 12, 13) are the real consumers. The Main Incomer (10) carries
 * all of them plus a few percent of losses, so no parent is ever below the sum of its children.
 */

import { PLANT } from './plants';

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const SITE_OFFSET = 5 * HOUR; // Asia/Karachi, no DST

/** Rated mean load in kW per meter unit id. The incomer is derived, its entry is used by live power only. */
export const BASE_KW: Record<number, number> = { 10: 392, 11: 205, 12: 140, 13: 32 };
const FEEDER_UNITS = [11, 12, 13];
export const INCOMER_UNIT = 10;
/** Workshop (unit 13) stopped answering at this fixed time of day (06:55 PKT); its load continues unmetered. */
export const WORKSHOP_UNIT = 13;
export const WORKSHOP_LOST_HOUR = 6 + 55 / 60;

/** The most recent occurrence of a fixed time of day (PKT): same instant on every reload and page. */
export function lastOccurrence(hourPkt: number, at = Date.now()): number {
  const t = siteDayStart(at) + hourPkt * HOUR;
  return t <= at ? t : t - DAY;
}

/** Pseudo-random in [0,1) from a number. */
export function rnd(n: number): number {
  const x = Math.sin(n * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

/** Plant load shape: a working-day curve with a night base. */
export function shape(hour: number): number {
  const day = Math.exp(-(((hour - 13) / 5.5) ** 2));
  return 0.4 + 0.5 * day;
}

/**
 * Reactive-to-active energy ratio by hour: a lightly loaded plant draws relatively more reactive power, so
 * the power factor dips below 0.90 overnight and recovers (about 0.96) at the daytime peak.
 */
export function reactiveRatio(hour: number): number {
  return 0.29 + 0.3 * (1 - (shape(hour) - 0.4) / 0.5);
}

/** Real consumption in kWh of one feeder load in the hour starting at `hourStart`. */
function feederKwh(unit: number, hourStart: number): number {
  const h = new Date(hourStart + SITE_OFFSET).getUTCHours();
  return (BASE_KW[unit] ?? 50) * shape(h) * (0.9 + 0.2 * rnd(hourStart / HOUR + unit)) * 0.9;
}

const PLANT_METERS = new Map(PLANT?.meters.map((m) => [m.unit, m]));

/** What the unit's meter would read in that hour (the incomer: all feeders plus 3-5 % losses). */
export function hourKwh(unit: number, hourStart: number): number {
  const plant = PLANT_METERS.get(unit);
  if (plant) return plant.kw * (0.996 + 0.008 * rnd(hourStart / HOUR + unit));
  if (unit !== INCOMER_UNIT) return feederKwh(unit, hourStart);
  const sum = FEEDER_UNITS.reduce((a, u) => a + feederKwh(u, hourStart), 0);
  return sum * (1.03 + 0.02 * rnd(hourStart / HOUR + 99));
}

/** Demo/e2e switch (`__qtecMock.setNoData`): these meters recorded no energy at all, so every total shows them as missing. */
const noData = new Set<number>();
export function setNoDataUnit(unit: number, on: boolean): void {
  if (on) noData.add(unit);
  else noData.delete(unit);
}

/** When the unit's meter last reported (offline meters stop early). */
export function lastSeenMs(unit: number, now: number): number {
  if (noData.has(unit)) return 0;
  const offline = unit === WORKSHOP_UNIT || PLANT_METERS.get(unit)?.online === false;
  return offline ? lastOccurrence(WORKSHOP_LOST_HOUR, now) : now;
}

/** `now` rounded down to the minute, so two pages loaded seconds apart read the same numbers. */
export const nowMinute = (now = Date.now()) => Math.floor(now / 60_000) * 60_000;

/** Energy in Wh the unit's meter recorded in [start, end), clipped to what it has reported. */
export function energyWh(
  unit: number,
  start: number,
  end: number,
  now = Date.now(),
  /** Optional per-hour multiplier by site hour of day (e.g. the reactive/active ratio). */
  weight: (hour: number) => number = () => 1,
): number {
  const stop = Math.min(end, lastSeenMs(unit, nowMinute(now)));
  let kwh = 0;
  for (let s = Math.floor((start + SITE_OFFSET) / HOUR) * HOUR - SITE_OFFSET; s < stop; s += HOUR) {
    const lo = Math.max(s, start);
    const hi = Math.min(s + HOUR, stop);
    if (hi > lo) {
      const h = new Date(s + SITE_OFFSET).getUTCHours();
      kwh += hourKwh(unit, s) * weight(h) * ((hi - lo) / HOUR);
    }
  }
  return Math.round(kwh * 1000);
}

/** Start of the site (Asia/Karachi) day containing `ms`. */
export const siteDayStart = (ms: number) =>
  Math.floor((ms + SITE_OFFSET) / DAY) * DAY - SITE_OFFSET;

/** Start of the production day (06:00 to 06:00 site time, the default calendar) containing `ms` (F-1b). */
export const productionDayStart = (ms: number) => siteDayStart(ms - 6 * HOUR) + 6 * HOUR;

/** kWh the unit has recorded so far today: the production day, as the real /overview answers (F-1a). */
export function todayKwh(unit: number, now = Date.now()): number {
  const from = productionDayStart(now);
  return energyWh(unit, from, from + DAY, now) / 1000;
}
