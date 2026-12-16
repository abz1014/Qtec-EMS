/**
 * Energy Usage "average per day": total energy divided by the days that actually have data (OD-04, I-4).
 * One implementation for the web page and the API template, so the screen and the files cannot differ.
 *
 * The old figure divided by the number of buckets from the period start to the last bucket with data, so empty
 * leading and middle days were counted (4,941 kWh with data on 3 of 30 days showed 247 instead of 1,647).
 *
 * Rule: average per day = total / (hours with data / 24). An hour has data when at least one of the selected
 * meters has energy for it. The report holds energy per bucket and meter with the minutes that were covered by
 * readings (`minutes`), so a bucket's data minutes are the largest `minutes` over the selected meters that have a
 * value in it. With several meters this is the "at least one meter" rule at bucket level: it never counts a
 * covered period twice and never counts a period nobody covered.
 *
 * TODO(C-2, OD-03): gap energy marked "estimated" counts as data once it is built; nothing is estimated yet.
 */

const MINUTE = 60_000;
const DAY_MINUTES = 1440;

/** What one meter has in one bucket (the part of an energy bucket the rule needs). */
export interface MeterBucketData {
  /** kWh in the bucket; null = no data (never 0). */
  value: number | null;
  /** Minutes of the bucket covered by readings. */
  minutes: number;
  /** Minutes the bucket should have (clipped to the period and to now); 0 when unknown. */
  expectedMinutes: number;
}

/** Minutes of one bucket with data over the selected meters (0 when none has a value). */
export function bucketDataMinutes(cells: readonly MeterBucketData[]): number {
  let best = 0;
  for (const c of cells) {
    if (c.value === null) continue;
    const m = Math.max(0, c.minutes);
    best = Math.max(
      best,
      c.expectedMinutes > 0 ? Math.min(m, c.expectedMinutes) : m,
    );
  }
  return best;
}

/** The part of an Energy Usage document the average needs. */
export interface AverageDoc {
  period: { from: string; to: string };
  generatedAt: string;
  buckets: readonly {
    ts: string;
    values: readonly (number | null)[];
    /** Minutes with data over the selected meters; absent in documents saved before this field existed. */
    dataMinutes?: number | undefined;
  }[];
}

export interface AveragePerDay {
  /** kWh per day; null when there is no data (shown as a dash, never 0). */
  value: number | null;
  /** Days with data (hours with data / 24), 0 when none. */
  dataDays: number;
  /** Days of the period that have started (the period end is cut at the time the report was made). */
  periodDays: number;
  /** "data for 20.5 of 30 days", or "no data in this period". */
  text: string;
}

/** One decimal, whole numbers without ".0". */
export const daysText = (d: number): string => {
  const r = Number(d.toFixed(1));
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
};

/**
 * @param total the report's total energy (sum of the sources' totals), null when none has data
 * Buckets without `dataMinutes` (older saved documents) count their whole length when they have a value.
 */
export function averagePerDay(
  doc: AverageDoc,
  total: number | null,
): AveragePerDay {
  const from = Date.parse(doc.period.from);
  const end = Math.min(Date.parse(doc.period.to), Date.parse(doc.generatedAt));
  const periodMinutes = Number.isFinite(end - from)
    ? Math.max(0, (end - from) / MINUTE)
    : 0;
  let dataMinutes = 0;
  doc.buckets.forEach((b, k) => {
    if (b.dataMinutes !== undefined) {
      dataMinutes += b.dataMinutes;
      return;
    }
    if (!b.values.some((v) => v !== null)) return;
    const next = doc.buckets[k + 1]?.ts ?? doc.period.to;
    const span =
      (Math.min(Date.parse(next), Date.parse(doc.period.to)) -
        Date.parse(b.ts)) /
      MINUTE;
    if (Number.isFinite(span)) dataMinutes += Math.max(0, span);
  });
  dataMinutes = Math.min(dataMinutes, periodMinutes);
  const periodDays = periodMinutes / DAY_MINUTES;
  if (total === null || dataMinutes <= 0)
    return {
      value: null,
      dataDays: 0,
      periodDays,
      text: "no data in this period",
    };
  const dataDays = dataMinutes / DAY_MINUTES;
  const m = daysText(periodDays);
  return {
    value: total / dataDays,
    dataDays,
    periodDays,
    text: `data for ${daysText(dataDays)} of ${m} ${m === "1" ? "day" : "days"}`,
  };
}
