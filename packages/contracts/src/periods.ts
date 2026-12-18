/**
 * Reporting periods with site-time boundaries.
 *
 * Site time is Asia/Karachi: UTC+5 all year, no DST, so fixed-offset arithmetic is exact. Weeks start on
 * Monday. All functions are pure (they take `now`), so they are safe to share with the API.
 */
import {
  addLabelDays,
  productionDayAt,
  productionDayByLabel,
  productionDaysBetween,
  productionMonthAt,
  productionMonthByLabel,
  needsSubHourData,
  type CalendarRule,
} from "./productionCalendar";

export const SITE_TIMEZONE = "Asia/Karachi";
export const SITE_OFFSET_MS = 5 * 3_600_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const PERIOD_PRESETS = [
  "today_over_yesterday",
  "week_over_week",
  "last_24h",
  "last_7d",
  "last_30d",
  "this_month",
  "today",
  "yesterday",
  "this_week",
  /** Mockup id `this_week_over_last`: alias of `week_over_week` (same ranges, same comparison). */
  "this_week_over_last",
  /** Previous calendar month (a full, closed period). */
  "last_month",
  /** Calendar year to date: January to December, monthly buckets. */
  "this_year",
  /** Rolling 12 calendar months ending with the current month, over the 12 months before. */
  "last_12m_over_prev",
] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

/** none: current period only. previous: also fetch the immediately preceding period of the same shape. */
export const COMPARE_MODES = ["none", "previous"] as const;
export type CompareMode = (typeof COMPARE_MODES)[number];

export const PERIOD_LABELS: Record<PeriodPreset, string> = {
  today_over_yesterday: "Today over yesterday",
  week_over_week: "This week over last week",
  last_24h: "Last 24 h",
  last_7d: "Last 7 d",
  last_30d: "Last 30 d",
  this_month: "This month",
  today: "Today",
  yesterday: "Yesterday",
  this_week: "This week",
  this_week_over_last: "This week over last week",
  last_month: "Last month",
  this_year: "This year",
  last_12m_over_prev: "Last 12 months over previous",
};

/** Presets that are a comparison by definition. */
export const COMPARE_PRESETS: readonly PeriodPreset[] = [
  "today_over_yesterday",
  "week_over_week",
  "this_week_over_last",
  "last_12m_over_prev",
];

export type PeriodGrain = "hour" | "day" | "month";

export interface PeriodRange {
  /** Epoch ms, inclusive. */
  from: number;
  /** Epoch ms, exclusive: the full axis end (may be in the future while the period is running). */
  to: number;
  label: string;
}

/**
 * The site's production calendar, as the period presets cut with it (F-1b). Without it a preset cuts at site
 * midnight, as before.
 */
export interface PeriodCut {
  rules: readonly CalendarRule[];
  timeZone: string;
}

export interface ResolvedPeriod {
  preset: PeriodPreset;
  label: string;
  grain: PeriodGrain;
  now: number;
  /** Period so far: from the boundary to `now`, for subtitles and queries that need no future buckets. */
  from: number;
  current: PeriodRange;
  /** Present when the compare mode is "previous" (or the preset is a comparison by definition). */
  previous: PeriodRange | null;
  /** Bucket starts of the current period axis. */
  buckets: number[];
  /** Index of the bucket still accumulating, or -1 when the period is closed. */
  inProgressIndex: number;
  /**
   * The calendar the period was cut with, when it was cut on the production day (a `PeriodCut` was given and the
   * preset is one of the production-day presets): day buckets start at the day start, not at midnight. Null otherwise.
   */
  cut: PeriodCut | null;
  /**
   * True when a boundary of the period or of a day bucket is not on a whole hour (a half-hour day start). The
   * hourly rollups cannot build such a period, so callers show no figure (F-1a rule).
   */
  needsSubHourData: boolean;
}

/** Presets that the production day changes (F-1b). The others keep their midnight cuts. */
export const PRODUCTION_DAY_PRESETS: readonly PeriodPreset[] = [
  "today_over_yesterday",
  "today",
  "yesterday",
  "this_week",
  "this_week_over_last",
  "week_over_week",
  "this_month",
  "last_month",
];

/** Site-local calendar parts of an instant. wd: 0 = Sunday. */
export function siteParts(ms: number) {
  const d = new Date(ms + SITE_OFFSET_MS);
  return {
    y: d.getUTCFullYear(),
    m: d.getUTCMonth(),
    d: d.getUTCDate(),
    h: d.getUTCHours(),
    wd: d.getUTCDay(),
  };
}

/** Epoch ms of site-local midnight for a calendar date (month may overflow, as in Date.UTC). */
export function siteMidnight(y: number, m: number, d: number): number {
  return Date.UTC(y, m, d) - SITE_OFFSET_MS;
}

export const startOfSiteHour = (ms: number) =>
  Math.floor((ms + SITE_OFFSET_MS) / HOUR) * HOUR - SITE_OFFSET_MS;

export function startOfSiteDay(ms: number): number {
  const p = siteParts(ms);
  return siteMidnight(p.y, p.m, p.d);
}

/** Monday 00:00 site time of the week containing `ms`. */
export function startOfSiteWeek(ms: number): number {
  const day = startOfSiteDay(ms);
  const sinceMonday = (siteParts(ms).wd + 6) % 7;
  return day - sinceMonday * DAY;
}

export function startOfSiteMonth(ms: number): number {
  const p = siteParts(ms);
  return siteMidnight(p.y, p.m, 1);
}

/** Bucket start instants covering [from, to) at the given grain. */
export function bucketStarts(
  from: number,
  to: number,
  grain: PeriodGrain,
): number[] {
  const out: number[] = [];
  if (grain === "month") {
    // Calendar months: site time has no DST, so month starts are exact midnights.
    const p = siteParts(from);
    for (let i = 0; ; i++) {
      const t = siteMidnight(p.y, p.m + i, 1);
      if (t >= to) break;
      if (t >= from) out.push(t);
    }
    return out;
  }
  const step = grain === "hour" ? HOUR : DAY;
  for (let t = from; t < to; t += step) out.push(t);
  return out;
}

/**
 * Resolve a preset against `now`. Comparison presets always carry a previous period; other presets get one
 * only when `compare` is "previous" (the preceding window of the same length, or the previous calendar month
 * for "This month").
 */
export function resolvePeriod(
  preset: PeriodPreset,
  now: number | Date,
  compare: CompareMode = "none",
  cut?: PeriodCut,
): ResolvedPeriod {
  const t = now instanceof Date ? now.getTime() : now;
  const today = startOfSiteDay(t);
  let grain: PeriodGrain;
  let cur: PeriodRange;
  let prev: PeriodRange;
  const production =
    cut && PRODUCTION_DAY_PRESETS.includes(preset)
      ? productionRanges(preset, t, cut)
      : null;

  switch (production ? "production" : preset) {
    case "production":
      ({ grain, cur, prev } = production!);
      break;
    case "today_over_yesterday":
      grain = "hour";
      cur = { from: today, to: today + DAY, label: "Today" };
      prev = { from: today - DAY, to: today, label: "Yesterday" };
      break;
    case "today":
      grain = "hour";
      cur = { from: today, to: today + DAY, label: "Today" };
      prev = { from: today - DAY, to: today, label: "Yesterday" };
      break;
    case "yesterday":
      grain = "hour";
      cur = { from: today - DAY, to: today, label: "Yesterday" };
      prev = { from: today - 2 * DAY, to: today - DAY, label: "Day before" };
      break;
    case "this_week": {
      const wk = startOfSiteWeek(t);
      grain = "day";
      cur = { from: wk, to: wk + 7 * DAY, label: "This week" };
      prev = { from: wk - 7 * DAY, to: wk, label: "Last week" };
      break;
    }
    case "this_week_over_last":
    case "week_over_week": {
      const wk = startOfSiteWeek(t);
      grain = "day";
      cur = { from: wk, to: wk + 7 * DAY, label: "This week" };
      prev = { from: wk - 7 * DAY, to: wk, label: "Last week" };
      break;
    }
    case "last_24h": {
      const end = startOfSiteHour(t) + HOUR;
      grain = "hour";
      cur = { from: end - 24 * HOUR, to: end, label: "Last 24 h" };
      prev = {
        from: end - 48 * HOUR,
        to: end - 24 * HOUR,
        label: "Previous 24 h",
      };
      break;
    }
    case "last_7d":
      grain = "day";
      cur = { from: today - 6 * DAY, to: today + DAY, label: "Last 7 d" };
      prev = {
        from: today - 13 * DAY,
        to: today - 6 * DAY,
        label: "Previous 7 d",
      };
      break;
    case "last_30d":
      grain = "day";
      cur = { from: today - 29 * DAY, to: today + DAY, label: "Last 30 d" };
      prev = {
        from: today - 59 * DAY,
        to: today - 29 * DAY,
        label: "Previous 30 d",
      };
      break;
    case "this_month": {
      const p = siteParts(t);
      const start = siteMidnight(p.y, p.m, 1);
      grain = "day";
      cur = {
        from: start,
        to: siteMidnight(p.y, p.m + 1, 1),
        label: "This month",
      };
      prev = {
        from: siteMidnight(p.y, p.m - 1, 1),
        to: start,
        label: "Last month",
      };
      break;
    }
    case "last_month": {
      const p = siteParts(t);
      grain = "day";
      cur = {
        from: siteMidnight(p.y, p.m - 1, 1),
        to: siteMidnight(p.y, p.m, 1),
        label: "Last month",
      };
      prev = {
        from: siteMidnight(p.y, p.m - 2, 1),
        to: siteMidnight(p.y, p.m - 1, 1),
        label: "Month before",
      };
      break;
    }
    case "this_year": {
      const p = siteParts(t);
      grain = "month";
      cur = {
        from: siteMidnight(p.y, 0, 1),
        to: siteMidnight(p.y + 1, 0, 1),
        label: "This year",
      };
      prev = {
        from: siteMidnight(p.y - 1, 0, 1),
        to: siteMidnight(p.y, 0, 1),
        label: "Last year",
      };
      break;
    }
    case "last_12m_over_prev": {
      const p = siteParts(t);
      grain = "month";
      cur = {
        from: siteMidnight(p.y, p.m - 11, 1),
        to: siteMidnight(p.y, p.m + 1, 1),
        label: "Last 12 months",
      };
      prev = {
        from: siteMidnight(p.y, p.m - 23, 1),
        to: siteMidnight(p.y, p.m - 11, 1),
        label: "Previous 12 months",
      };
      break;
    }
  }

  const buckets = production
    ? productionBucketStarts(cur.from, cur.to, grain, cut!)
    : bucketStarts(cur.from, cur.to, grain);
  let inProgressIndex = -1;
  if (t >= cur.from && t < cur.to) {
    // The last bucket that starts at or before `now` (months have unequal lengths).
    inProgressIndex = 0;
    for (let i = 0; i < buckets.length; i++) if (buckets[i]! <= t) inProgressIndex = i;
  }
  const withPrev = compare === "previous" || COMPARE_PRESETS.includes(preset);

  return {
    preset,
    label: PERIOD_LABELS[preset],
    grain,
    now: t,
    from: cur.from,
    current: cur,
    previous: withPrev ? prev : null,
    buckets,
    inProgressIndex,
    cut: production ? cut! : null,
    needsSubHourData: production
      ? [cur, prev].some((r) => !onWholeHours(r.from) || !onWholeHours(r.to)) ||
        buckets.some((b) => !onWholeHours(b))
      : false,
  };
}

const onWholeHours = (ms: number) => ms % HOUR === 0;

/** Bucket starts of a period cut on the production day: hours, or production days (day grain). */
export function productionBucketStarts(
  from: number,
  to: number,
  grain: PeriodGrain,
  cut: PeriodCut,
): number[] {
  if (grain === "day")
    return productionDaysBetween(cut.rules, cut.timeZone, from, to).map(
      (d) => d.start,
    );
  return bucketStarts(from, to, grain);
}

/**
 * Bucket starts of a range of a resolved period: production days when the period was cut on the production day,
 * else the plain buckets. Use it for the previous range of a comparison, which `buckets` does not cover.
 */
export function periodBucketStarts(
  period: { cut: PeriodCut | null; grain: PeriodGrain },
  range: { from: number; to: number },
): number[] {
  return period.cut
    ? productionBucketStarts(range.from, range.to, period.grain, period.cut)
    : bucketStarts(range.from, range.to, period.grain);
}

/** Monday label (`YYYY-MM-DD`) of the week that holds a production-day label. Weeks start on Monday. */
function mondayOf(label: string): string {
  const [y, m, d] = label.split("-").map(Number) as [number, number, number];
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addLabelDays(label, -((wd + 6) % 7));
}

/**
 * The ranges of the production-day presets: today, yesterday, this week (Monday to Sunday, in production days) and
 * this month (the production month, from the 1st at the day start). A day is cut where the site's rule for that
 * day says, so a day with a changed start is 23 or 25 hours long.
 */
function productionRanges(
  preset: PeriodPreset,
  t: number,
  cut: PeriodCut,
): { grain: PeriodGrain; cur: PeriodRange; prev: PeriodRange } {
  const { rules, timeZone: tz } = cut;
  const day = productionDayAt(rules, tz, t);
  const range = (label: string, nameOfRange: string): PeriodRange => {
    const d = productionDayByLabel(rules, tz, label);
    return { from: d.start, to: d.end, label: nameOfRange };
  };
  const span = (a: string, b: string, name: string): PeriodRange => ({
    from: productionDayByLabel(rules, tz, a).start,
    to: productionDayByLabel(rules, tz, b).start,
    label: name,
  });
  switch (preset) {
    case "yesterday":
      return {
        grain: "hour",
        cur: range(addLabelDays(day.label, -1), "Yesterday"),
        prev: range(addLabelDays(day.label, -2), "Day before"),
      };
    case "this_week":
    case "this_week_over_last":
    case "week_over_week": {
      const mon = mondayOf(day.label);
      return {
        grain: "day",
        cur: span(mon, addLabelDays(mon, 7), "This week"),
        prev: span(addLabelDays(mon, -7), mon, "Last week"),
      };
    }
    case "this_month": {
      const m = productionMonthAt(rules, tz, t);
      const [y, mo] = m.month.split("-").map(Number) as [number, number];
      const prevMonth = mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, "0")}`;
      const pm = productionMonthByLabel(rules, tz, prevMonth);
      return {
        grain: "day",
        cur: { from: m.start, to: m.end, label: "This month" },
        prev: { from: pm.start, to: pm.end, label: "Last month" },
      };
    }
    case "last_month": {
      const m = productionMonthAt(rules, tz, t);
      const [y, mo] = m.month.split("-").map(Number) as [number, number];
      const monthOf = (k: number) => {
        const d = new Date(Date.UTC(y, mo - 1 - k, 1));
        return productionMonthByLabel(
          rules,
          tz,
          `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`,
        );
      };
      const a = monthOf(1);
      const b = monthOf(2);
      return {
        grain: "day",
        cur: { from: a.start, to: a.end, label: "Last month" },
        prev: { from: b.start, to: b.end, label: "Month before" },
      };
    }
    default:
      // today, today_over_yesterday
      return {
        grain: "hour",
        cur: range(day.label, "Today"),
        prev: range(addLabelDays(day.label, -1), "Yesterday"),
      };
  }
}

/**
 * True when an instant is exactly the start of a production day that is not also a site midnight: a window that
 * starts there was cut on the production day, so its day buckets are production days (F-1b).
 */
export function startsProductionDay(cut: PeriodCut, ms: number): boolean {
  if (!Number.isFinite(ms)) return false;
  return productionDayAt(cut.rules, cut.timeZone, ms).start === ms && ms !== startOfSiteDay(ms);
}

/** True when the presets cut with this calendar need minute data the hourly rollups do not have. */
export function periodNeedsSubHourData(
  cut: PeriodCut,
  from: number,
  to: number,
): boolean {
  return productionDaysBetween(cut.rules, cut.timeZone, from, to).some((d) =>
    needsSubHourData(cut.rules, cut.timeZone, d.label),
  );
}

/** ISO string with the +05:00 offset, as the API expects. */
export function toSiteIso(ms: number): string {
  return `${new Date(ms + SITE_OFFSET_MS).toISOString().slice(0, 19)}+05:00`;
}

/** Like `toSiteIso`, keeping the milliseconds (`2026-12-03T21:16:29.123+05:00`). A separate function: `toSiteIso` is passed to `map`. */
export function toSiteIsoMs(ms: number): string {
  return `${new Date(ms + SITE_OFFSET_MS).toISOString().slice(0, 23)}+05:00`;
}
