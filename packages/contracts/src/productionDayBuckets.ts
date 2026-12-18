/**
 * Day buckets on the production day (F-1b).
 *
 * The energy service cuts a "day" at site midnight. A period cut on the production day (06:00 to 06:00 by default)
 * is therefore read as hours and added up here, one bucket per production day. The sums are the same hours the
 * service adds up for a total, so the buckets of a period add up to the period total.
 */
import type { EnergyBucket } from "./energy";
import { type PeriodCut } from "./periods";
import { productionDayAt } from "./productionCalendar";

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
  const byDay = new Map<number, { start: number; end: number; rows: EnergyBucket[] }>();
  for (const h of hours) {
    const t = Date.parse(h.ts);
    if (!Number.isFinite(t)) continue;
    const day = productionDayAt(cut.rules, cut.timeZone, t);
    const g = byDay.get(day.start) ?? { start: day.start, end: day.end, rows: [] };
    g.rows.push(h);
    byDay.set(day.start, g);
  }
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

const sum = (rows: readonly EnergyBucket[], k: "nOk" | "nGap" | "nReset" | "minutes" | "expectedMinutes") =>
  rows.reduce((a, r) => a + r[k], 0);

const round = (n: number) => Math.round(n * 1e6) / 1e6;
