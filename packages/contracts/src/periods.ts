/**
 * Reporting periods with site-time boundaries.
 *
 * Site time is Asia/Karachi: UTC+5 all year, no DST, so fixed-offset arithmetic is exact. Weeks start on
 * Monday unless the site chose another day (`PeriodCut.weekStartDay`, owner answer C1). All functions are pure
 * (they take `now`), so they are safe to share with the API.
 */
import {
  addLabelDays,
  DEFAULT_WEEK_START_DAY,
  productionDayAt,
  productionDayByLabel,
  productionDaysBetween,
  productionMonthAt,
  productionMonthByLabel,
  hasPartHourStart,
  needsSubHourData,
  zoneOffsetMs,
  type CalendarRule,
} from "./productionCalendar";

import { productionMonthBucketStarts } from "./productionDayBuckets";
import { SITE_OFFSET_MS, siteParts } from "./siteTime";
// The site zone and `siteParts` live in a small module of their own: the web entry chunk needs them for the clock
// and the shell, and must not carry the whole of this file with them (build budget).
export { SITE_TIMEZONE, SITE_OFFSET_MS, siteParts } from "./siteTime";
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
  /** The day the week starts on, 1 = Monday to 7 = Sunday (site setting, owner answer C1). Monday when absent. */
  weekStartDay?: number;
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
   * preset is one of the production-day presets): day buckets start at the day start, not at midnight, and month
   * buckets are production months. Null otherwise.
   */
  cut: PeriodCut | null;
}

/** Presets that the production day changes (F-1b, owner answer C3). `last_24h` is rolling, not cut on a day. */
export const PRODUCTION_DAY_PRESETS: readonly PeriodPreset[] = [
  "today_over_yesterday",
  "today",
  "yesterday",
  "this_week",
  "this_week_over_last",
  "week_over_week",
  "this_month",
  "last_month",
  "last_7d",
  "last_30d",
  "this_year",
  "last_12m_over_prev",
];

/**
 * The presets added by C3. A site that still has a half-hour day or shift start keeps them on midnight, as before:
 * the hourly roll-ups cannot split such a day, and these screens showed figures until now (owner answer C6, "a
 * site that already has a half-hour start keeps working").
 */
const MIDNIGHT_ON_PART_HOUR: readonly PeriodPreset[] = [
  "last_7d",
  "last_30d",
  "this_year",
  "last_12m_over_prev",
];

/** Presets whose cost is a billing figure: it follows bill dates, the calendar month until F-4 (owner answer C5). */
export const BILLING_COST_PRESETS: readonly PeriodPreset[] = [
  "this_month",
  "last_month",
  "this_year",
  "last_12m_over_prev",
];

/**
 * The calendar a COST period is cut with (owner answer C5): the production day, priced hour by hour, except for
 * the billing-month figures. A period the hourly roll-ups cannot build (a half-hour start) stays on midnight, as
 * before. Undefined = cut at midnight.
 */
export function costPeriodCut(
  preset: PeriodPreset,
  now: number,
  cut: PeriodCut | null | undefined,
): PeriodCut | undefined {
  if (!cut || BILLING_COST_PRESETS.includes(preset)) return undefined;
  // decided on the days themselves: a part hour comes from a half-hour start or from a half-hour time zone
  const r = resolvePeriod(preset, now, "none", cut).current;
  return periodNeedsSubHourData(cut, r.from, r.to) ? undefined : cut;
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

/** 00:00 site time of the first day (Monday unless the site chose another) of the week containing `ms`. */
export function startOfSiteWeek(
  ms: number,
  weekStartDay: number = DEFAULT_WEEK_START_DAY,
): number {
  const day = startOfSiteDay(ms);
  const sinceStart = (siteParts(ms).wd - (weekStartDay % 7) + 7) % 7;
  return day - sinceStart * DAY;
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
  let production =
    cut && PRODUCTION_DAY_PRESETS.includes(preset)
      ? productionRanges(preset, t, cut)
      : null;
  if (
    production &&
    MIDNIGHT_ON_PART_HOUR.includes(preset) &&
    periodNeedsSubHourData(cut!, production.prev.from, production.cur.to)
  )
    production = null;
  // owner answer C3: on a screen (a calendar is given) "Last 24 h" is now minus 24 h, to the minute
  const rolling = preset === "last_24h" && !!cut;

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
      const wk = startOfSiteWeek(t, cut?.weekStartDay);
      grain = "day";
      cur = { from: wk, to: wk + 7 * DAY, label: "This week" };
      prev = { from: wk - 7 * DAY, to: wk, label: "Last week" };
      break;
    }
    case "this_week_over_last":
    case "week_over_week": {
      const wk = startOfSiteWeek(t, cut?.weekStartDay);
      grain = "day";
      cur = { from: wk, to: wk + 7 * DAY, label: "This week" };
      prev = { from: wk - 7 * DAY, to: wk, label: "Last week" };
      break;
    }
    case "last_24h": {
      // to the end of the running minute when rolling, else to the next full hour
      const end = rolling
        ? Math.floor(t / 60_000) * 60_000 + 60_000
        : startOfSiteHour(t) + HOUR;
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
    : // a rolling window starts inside an hour; its hour buckets are the whole hours after that
      bucketStarts(rolling ? Math.ceil(cur.from / HOUR) * HOUR : cur.from, cur.to, grain);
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
  };
}


/** Bucket starts of a period cut on the production day: hours, production days or production months. */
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
  if (grain === "month")
    return productionMonthBucketStarts(cut, from, to).filter((s) => s >= from);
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
    : bucketStarts(
        period.grain === "hour" ? Math.ceil(range.from / HOUR) * HOUR : range.from,
        range.to,
        period.grain,
      );
}

/** Label (`YYYY-MM-DD`) of the first day of the week that holds a production-day label (Monday by default). */
export function weekStartLabel(
  label: string,
  weekStartDay: number = DEFAULT_WEEK_START_DAY,
): string {
  const [y, m, d] = label.split("-").map(Number) as [number, number, number];
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addLabelDays(label, -((wd - (weekStartDay % 7) + 7) % 7));
}

/**
 * The ranges of the production-day presets: today, yesterday, this week (seven production days from the site's
 * week-start day), the last 7 and 30 production days, this and last month (production months, from the 1st at the
 * day start), this year (from 1 January at the day start) and the last 12 production months. A day is cut where the
 * site's rule for that day says, so a day with a changed start is 23 or 25 hours long.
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
      const first = weekStartLabel(day.label, cut.weekStartDay);
      return {
        grain: "day",
        cur: span(first, addLabelDays(first, 7), "This week"),
        prev: span(addLabelDays(first, -7), first, "Last week"),
      };
    }
    case "last_7d":
    case "last_30d": {
      const n = preset === "last_7d" ? 7 : 30;
      const end = addLabelDays(day.label, 1);
      const start = addLabelDays(end, -n);
      return {
        grain: "day",
        cur: span(start, end, `Last ${n} d`),
        prev: span(addLabelDays(start, -n), start, `Previous ${n} d`),
      };
    }
    case "this_year":
    case "last_12m_over_prev": {
      const [y, mo] = day.label.split("-").map(Number) as [number, number];
      /** Start of the production month `k` months after January of year `y` (k may be negative). */
      const monthStart = (k: number) => {
        const d = new Date(Date.UTC(y, k, 1));
        return productionMonthByLabel(
          rules,
          tz,
          `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`,
        ).start;
      };
      const between = (a: number, b: number, label: string): PeriodRange => ({
        from: monthStart(a),
        to: monthStart(b),
        label,
      });
      return preset === "this_year"
        ? {
            grain: "month",
            cur: between(0, 12, "This year"),
            prev: between(-12, 0, "Last year"),
          }
        : {
            grain: "month",
            cur: between(mo - 12, mo, "Last 12 months"),
            prev: between(mo - 24, mo - 12, "Previous 12 months"),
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

/**
 * True when the day or month buckets of [from, to) are cut on the production day: the window starts on a production
 * day start and, at its start or anywhere later, a day does not start at midnight (the day start can be moved to
 * 00:00 and back). A window that ends on a midnight which is no day start was cut at midnight (a bill month).
 */
export function windowOnProductionDay(
  cut: PeriodCut,
  from: number,
  to: number,
): boolean {
  if (!Number.isFinite(from)) return false;
  if (startsProductionDay(cut, from)) return true;
  // a site whose day always starts at 00:00 has no production day to cut on
  if (!(to > from) || cut.rules.every((r) => r.dayStart === "00:00")) return false;
  const startOfDay = (ms: number) =>
    productionDayAt(cut.rules, cut.timeZone, ms).start;
  if (startOfDay(from) !== from) return false;
  if (to === startOfSiteDay(to) && startOfDay(to) !== to) return false;
  return productionDaysBetween(cut.rules, cut.timeZone, from, to).some((d) =>
    startsProductionDay(cut, d.start),
  );
}

/** True when the presets cut with this calendar need minute data the hourly rollups do not have. */
export function periodNeedsSubHourData(
  cut: PeriodCut,
  from: number,
  to: number,
): boolean {
  // Cheap answer first (this runs on every render, over up to two years of days): whole-hour starts in a zone
  // on whole hours need no finer data. The zone is looked at once a month across the window.
  if (!hasPartHourStart(cut.rules)) {
    const month = 30 * DAY;
    let t = from;
    while (t < to && zoneOffsetMs(t, cut.timeZone) % HOUR === 0) t += month;
    if (t >= to && zoneOffsetMs(to, cut.timeZone) % HOUR === 0) return false;
  }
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
