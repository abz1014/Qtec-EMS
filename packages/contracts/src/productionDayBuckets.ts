/**
 * Day buckets on the production day (F-1b).
 *
 * The energy service cuts a "day" at site midnight. A period cut on the production day (06:00 to 06:00 by default)
 * is therefore read as hours and added up here, one bucket per production day. The sums are the same hours the
 * service adds up for a total, so the buckets of a period add up to the period total.
 */
import type { EnergyBucket } from "./energy";
import type { PeriodCut } from "./periods";
import {
  productionDaysBetween,
  productionMonthAt,
  productionMonthByLabel,
} from "./productionCalendar";

const HOUR = 3_600_000;

/**
 * Add hour buckets up into production-day buckets. A day with no hour row gets no bucket; a bucket's
 * `energy` is null when none of its hours had a value (never 0), and it is `complete` only when every hour of the
 * day is present and complete. The bucket `ts` is the production day start (ISO, UTC).
 */
export function rebucketToProductionDays(
  hours: readonly EnergyBucket[],
  cut: PeriodCut,
): EnergyBucket[] {
  return rebucketManyToProductionDays([hours], cut)[0]!;
}

/**
 * The same for several series at once (one per meter): the production-day boundaries of the whole range are worked
 * out ONCE and every row is placed by binary search. (Working the day out per row costs about 70 microseconds, which
 * froze the browser at 100 meters x 744 hours.)
 */
export function rebucketManyToProductionDays(
  series: ReadonlyArray<readonly EnergyBucket[]>,
  cut: PeriodCut,
): EnergyBucket[][] {
  return rebucketManyToProductionPeriods(series, cut, "day");
}

/** Start and end of the production month with label `YYYY-MM` after the given one. */
const nextMonthLabel = (month: string): string => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};

/** The longest run of production months looked at (guards a runaway loop; about 50 years). */
const MAX_MONTHS = 600;

/**
 * Production months that overlap [from, to), oldest first: a month runs from the 1st at the day start to the next
 * 1st at the day start (reports, F-1c). The first one may start before `from`.
 */
export function productionMonthsBetween(
  cut: PeriodCut,
  from: number,
  to: number,
): Array<{ start: number; end: number }> {
  if (!(to > from)) return [];
  const out: Array<{ start: number; end: number }> = [];
  let m = productionMonthAt(cut.rules, cut.timeZone, from);
  for (;;) {
    out.push({ start: m.start, end: m.end });
    if (m.end >= to || out.length >= MAX_MONTHS) break;
    m = productionMonthByLabel(cut.rules, cut.timeZone, nextMonthLabel(m.month));
  }
  return out;
}

/** The starts of the production months that overlap [from, to). */
export const productionMonthBucketStarts = (cut: PeriodCut, from: number, to: number): number[] =>
  productionMonthsBetween(cut, from, to).map((m) => m.start);

/**
 * Like `rebucketManyToProductionDays`, for a "day" or a "month" unit: a month bucket is a production month (the 1st at
 * the day start to the next 1st at the day start).
 */
export function rebucketManyToProductionPeriods(
  series: ReadonlyArray<readonly EnergyBucket[]>,
  cut: PeriodCut,
  unit: "day" | "month",
): EnergyBucket[][] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const hours of series)
    for (const h of hours) {
      const t = Date.parse(h.ts);
      if (!Number.isFinite(t)) continue;
      if (t < lo) lo = t;
      if (t > hi) hi = t;
    }
  if (!Number.isFinite(lo)) return series.map(() => []);
  const days =
    unit === "day"
      ? productionDaysBetween(cut.rules, cut.timeZone, lo, hi + 1)
      : productionMonthsBetween(cut, lo, hi + 1);
  const starts = days.map((d) => d.start);
  const dayIndex = (t: number): number => {
    let a = 0;
    let z = starts.length - 1;
    while (a < z) {
      const mid = (a + z + 1) >> 1;
      if (starts[mid]! <= t) a = mid;
      else z = mid - 1;
    }
    return a;
  };
  return series.map((hours) => {
    const byDay = new Map<number, { start: number; end: number; rows: EnergyBucket[] }>();
    for (const h of hours) {
      const t = Date.parse(h.ts);
      if (!Number.isFinite(t)) continue;
      const day = days[dayIndex(t)]!;
      const g = byDay.get(day.start) ?? { start: day.start, end: day.end, rows: [] };
      g.rows.push(h);
      byDay.set(day.start, g);
    }
    return buildDays(byDay);
  });
}

function buildDays(
  byDay: Map<number, { start: number; end: number; rows: EnergyBucket[] }>,
): EnergyBucket[] {
  return [...byDay.values()]
    .sort((a, b) => a.start - b.start)
    .map((g) => {
      const withEnergy = g.rows.filter((r) => r.energy !== null);
            const out: EnergyBucket = {
        ts: new Date(g.start).toISOString(),
        energy: withEnergy.length ? String(round(withEnergy.reduce((a, r) => a + Number(r.energy), 0))) : null,
        nOk: sum(g.rows, "nOk"),
        nGap: sum(g.rows, "nGap"),
        nReset: sum(g.rows, "nReset"),
        minutes: sum(g.rows, "minutes"),
        expectedMinutes: sum(g.rows, "expectedMinutes"),
        complete:
          g.rows.length === Math.round((g.end - g.start) / HOUR) && g.rows.every((r) => r.complete),
      };
      // only when every hour with a value carries it, so a partial sum is never passed off as the day
      if (withEnergy.length && withEnergy.every((r) => r.energyKwh !== undefined))
        out.energyKwh = round(withEnergy.reduce((a, r) => a + (r.energyKwh as number), 0));
      return out;
    });
}

/**
 * Add the calendar-month buckets the service returns for one production-month window into one bucket (the window
 * starts and ends at the day start, so it holds part of two calendar months). `expectedRows` is how many calendar
 * months the elapsed part of the window touches: a missing row means missing data, so the bucket is not complete.
 */
export function sumToBucket(
  rows: readonly EnergyBucket[],
  ts: number,
  expectedRows: number,
): EnergyBucket | null {
  if (rows.length === 0) return null;
  const withEnergy = rows.filter((r) => r.energy !== null);
  const out: EnergyBucket = {
    ts: new Date(ts).toISOString(),
    energy: withEnergy.length ? String(round(withEnergy.reduce((a, r) => a + Number(r.energy), 0))) : null,
    nOk: sum(rows, "nOk"),
    nGap: sum(rows, "nGap"),
    nReset: sum(rows, "nReset"),
    minutes: sum(rows, "minutes"),
    expectedMinutes: sum(rows, "expectedMinutes"),
    complete: rows.length >= expectedRows && rows.every((r) => r.complete),
  };
  if (withEnergy.length && withEnergy.every((r) => r.energyKwh !== undefined))
    out.energyKwh = round(withEnergy.reduce((a, r) => a + (r.energyKwh as number), 0));
  return out;
}

const sum = (rows: readonly EnergyBucket[], k: "nOk" | "nGap" | "nReset" | "minutes" | "expectedMinutes") =>
  rows.reduce((a, r) => a + r[k], 0);

const round = (n: number) => Math.round(n * 1e6) / 1e6;
