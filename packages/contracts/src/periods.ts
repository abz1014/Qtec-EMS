/**
 * Reporting periods with site-time boundaries.
 *
 * Site time is Asia/Karachi: UTC+5 all year, no DST, so fixed-offset arithmetic is exact. Weeks start on
 * Monday. All functions are pure (they take `now`), so they are safe to share with the API.
 */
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
}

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
): ResolvedPeriod {
  const t = now instanceof Date ? now.getTime() : now;
  const today = startOfSiteDay(t);
  let grain: PeriodGrain;
  let cur: PeriodRange;
  let prev: PeriodRange;

  switch (preset) {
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

  const buckets = bucketStarts(cur.from, cur.to, grain);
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
  };
}

/** ISO string with the +05:00 offset, as the API expects. */
export function toSiteIso(ms: number): string {
  return `${new Date(ms + SITE_OFFSET_MS).toISOString().slice(0, 19)}+05:00`;
}

/** Like `toSiteIso`, keeping the milliseconds (`2026-12-03T21:16:29.123+05:00`). A separate function: `toSiteIso` is passed to `map`. */
export function toSiteIsoMs(ms: number): string {
  return `${new Date(ms + SITE_OFFSET_MS).toISOString().slice(0, 23)}+05:00`;
}
