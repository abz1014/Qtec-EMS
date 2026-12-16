/**
 * Energy Usage "average": total energy divided by the time that actually has data (OD-04, I-4). One implementation
 * for the web pages and the API template, so the screen and the files cannot differ.
 *
 * The old figure divided by the number of buckets from the period start to the last bucket with data, so empty
 * leading and middle days were counted (4,941 kWh with data on 3 of 30 days showed 247 instead of 1,647).
 *
 * Rule: average per day = total / (hours with data / 24); an hour-grain report shows average per hour =
 * total / hours with data. An hour has data when at least one of the selected meters has energy for it.
 * The energy service reports per bucket and meter the minutes covered (`minutes`). A communication gap puts its
 * whole energy, and all its minutes, on the bucket where the gap starts (the total keeps that energy), so the
 * minutes above a bucket's length are carried forward into the following buckets of that meter (each up to its own
 * length). Gap time therefore counts as data, consistent with the total (OD-03). Across the selected meters a
 * bucket takes the largest of their minutes (at least one meter has data); this is exact when the meters' data
 * overlaps and can be lower than the union when two meters cover different parts of one bucket.
 *
 * TODO(C-2, OD-03): gap energy marked "estimated" is shown as estimated once it is built; the minutes already count.
 */

const MINUTE = 60_000;
const DAY_MINUTES = 1440;

/** What one meter has in one bucket (the part of an energy bucket the rule needs). */
export interface MeterBucketData {
  /** kWh in the bucket; null = no data (never 0). */
  value: number | null;
  /** Minutes covered by readings, gap minutes included (a gap's minutes sit on the bucket where it starts). */
  minutes: number;
}

/** Minutes each bucket can hold: its length cut to the period and to now (0 for a bucket not yet started). */
export function bucketCapMinutes(
  starts: readonly number[],
  from: number,
  to: number,
  now: number,
): number[] {
  const end = Math.min(to, now);
  return starts.map((s, k) => {
    const e = Math.min(starts[k + 1] ?? to, end);
    return Math.max(0, (e - Math.max(s, from)) / MINUTE);
  });
}

/**
 * Minutes with data in each bucket over the selected meters. `meters[m][k]` is meter m in bucket k, `caps[k]` the
 * most bucket k can hold (`bucketCapMinutes`).
 */
export function dataMinutesPerBucket(
  meters: readonly (readonly MeterBucketData[])[],
  caps: readonly number[],
): number[] {
  const out = caps.map(() => 0);
  for (const cells of meters) {
    let carry = 0;
    caps.forEach((cap, k) => {
      const c = cells[k];
      const own = c && c.value !== null ? Math.max(0, c.minutes) : 0;
      const inside = Math.min(own, cap);
      const take = Math.min(cap - inside, carry);
      carry = carry - take + (own - inside);
      out[k] = Math.max(out[k]!, inside + take);
    });
  }
  return out;
}

const HOUR = 3_600_000;

/** Start of each whole hour that overlaps [from, min(to, now)). The site's UTC+5 offset is a whole number of hours. */
export function hourAxis(from: number, to: number, now: number): number[] {
  const end = Math.min(to, now);
  const out: number[] = [];
  for (let h = Math.floor(from / HOUR) * HOUR; h < end; h += HOUR) out.push(h);
  return out;
}

/**
 * Minutes with data in each report bucket, from the HOUR-grain energy of the selected meters (`byMeter[m]` maps an
 * hour start to that meter's hour). Per meter an hour is covered when it has a reading or lies inside a gap
 * interval (the gap's minutes are carried forward from the bucket where it starts, `dataMinutesPerBucket`); an hour
 * counts when any selected meter covers it (the largest minutes among the meters for that one hour). The hours are
 * then summed into the report buckets, so hour, day and month reports of one period agree.
 */
export function coveredMinutesByBucket(
  byMeter: readonly ReadonlyMap<number, MeterBucketData>[],
  bucketStarts: readonly number[],
  from: number,
  to: number,
  now: number,
): number[] {
  const hours = hourAxis(from, to, now);
  const empty: MeterBucketData = { value: null, minutes: 0 };
  const perHour = dataMinutesPerBucket(
    byMeter.map((m) => hours.map((h) => m.get(h) ?? empty)),
    bucketCapMinutes(hours, from, to, now),
  );
  const out = bucketStarts.map(() => 0);
  let k = 0;
  hours.forEach((h, i) => {
    while (k + 1 < bucketStarts.length && bucketStarts[k + 1]! <= h) k++;
    if (bucketStarts.length > 0 && h >= bucketStarts[0]!) out[k] = out[k]! + perHour[i]!;
  });
  return out;
}

/** The part of an Energy Usage document the average needs. */
export interface AverageDoc {
  rollup: "hour" | "day" | "month";
  period: { from: string; to: string };
  generatedAt: string;
  buckets: readonly {
    ts: string;
    values: readonly (number | null)[];
    /** Minutes with data over the selected meters; absent in documents saved before this field existed. */
    dataMinutes?: number | undefined;
  }[];
}

export interface AveragePerUnit {
  /** The unit the average is per: an hour-grain report shows it per hour, every other grain per day. */
  per: "day" | "hour";
  /** "Average per day" / "Average per hour". */
  label: string;
  /** kWh per day (or per hour); null when there is no data (shown as a dash, never 0). */
  value: number | null;
  /** Days (or hours) with data, 0 when none. */
  dataUnits: number;
  /** Days (or hours) of the period that have started (the period end is cut at the time the report was made). */
  periodUnits: number;
  /** "data for 20.5 of 30 days", "data for 14 of 24 hours", or "no data in this period". */
  text: string;
}

/** One decimal, whole numbers without ".0". */
export const daysText = (d: number): string => {
  const r = Number(d.toFixed(1));
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
};

/** The average from minutes: shared by the report and the Energy page. */
export function averageFromMinutes(
  total: number | null,
  dataMinutes: number,
  periodMinutes: number,
  per: "day" | "hour",
): AveragePerUnit {
  const size = per === "day" ? DAY_MINUTES : 60;
  const word = per === "day" ? "day" : "hour";
  const label = `Average per ${word}`;
  const data = Math.min(dataMinutes, periodMinutes);
  const periodUnits = periodMinutes / size;
  if (total === null || data <= 0)
    return {
      per,
      label,
      value: null,
      dataUnits: 0,
      periodUnits,
      text: "no data in this period",
    };
  const dataUnits = data / size;
  const m = daysText(periodUnits);
  return {
    per,
    label,
    value: total / dataUnits,
    dataUnits,
    periodUnits,
    text: `data for ${daysText(dataUnits)} of ${m} ${word}${m === "1" ? "" : "s"}`,
  };
}

/**
 * @param total the report's total energy (sum of the sources' totals), null when none has data
 * Buckets without `dataMinutes` (older saved documents) count their whole length when they have a value.
 */
export function averagePerDay(
  doc: AverageDoc,
  total: number | null,
): AveragePerUnit {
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
    const next = Math.min(
      Date.parse(doc.buckets[k + 1]?.ts ?? doc.period.to),
      end,
    );
    const span = (next - Date.parse(b.ts)) / MINUTE;
    if (Number.isFinite(span)) dataMinutes += Math.max(0, span);
  });
  return averageFromMinutes(
    total,
    dataMinutes,
    periodMinutes,
    doc.rollup === "hour" ? "hour" : "day",
  );
}
