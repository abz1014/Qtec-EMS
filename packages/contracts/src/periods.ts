/**
 * Reporting periods with site-time boundaries.
 *
 * Site time is Asia/Karachi: UTC+5 all year, no DST, so fixed-offset arithmetic is exact. Weeks start on
 * Monday. All functions are pure (they take `now`), so they are safe to share with the API.
 */
import { z } from "zod";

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
] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];
export const PeriodPresetSchema = /* @__PURE__ */ z.enum(PERIOD_PRESETS);

/** none: current period only. previous: also fetch the immediately preceding period of the same shape. */
export const COMPARE_MODES = ["none", "previous"] as const;
export type CompareMode = (typeof COMPARE_MODES)[number];
export const CompareModeSchema = /* @__PURE__ */ z.enum(COMPARE_MODES);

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
};

/** Presets that are a comparison by definition. */
export const COMPARE_PRESETS: readonly PeriodPreset[] = [
  "today_over_yesterday",
  "week_over_week",
];

export type PeriodGrain = "hour" | "day";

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
  const step = grain === "hour" ? HOUR : DAY;
  const out: number[] = [];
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
  }

  const buckets = bucketStarts(cur.from, cur.to, grain);
  const step = grain === "hour" ? HOUR : DAY;
  const inProgressIndex =
    t >= cur.from && t < cur.to ? Math.floor((t - cur.from) / step) : -1;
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
