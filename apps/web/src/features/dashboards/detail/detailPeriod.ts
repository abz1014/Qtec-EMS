/**
 * Periods for the gadget detail view. Wider than the dashboard presets: the detail has its own period
 * selector (Today, Yesterday, Last 24 h, Last 7 d, This week, This month, Last 30 d, Custom) and a compare
 * mode. Everything is site time (Asia/Karachi, fixed +05:00), so plain offset arithmetic is exact.
 */
import {
  bucketStarts,
  productionBucketStarts,
  resolvePeriod,
  periodNeedsSubHourData,
  PRODUCTION_DAY_PRESETS,
  siteMidnight,
  siteParts,
  startOfSiteDay,
  startOfSiteHour,
  startOfSiteMonth,
  startOfSiteWeek,
  type CompareMode,
  type PeriodCut,
  type PeriodGrain,
  type PeriodPreset,
  type PeriodRange,
  type ResolvedPeriod,
} from '@qtech-ems/contracts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The data-health endpoint refuses spans over 31 days, so a custom range is capped there. */
export const MAX_CUSTOM_DAYS = 31;

export const DETAIL_PERIODS = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'last_24h', label: 'Last 24 h' },
  { key: 'last_7d', label: 'Last 7 d' },
  { key: 'this_week', label: 'This week' },
  { key: 'this_month', label: 'This month' },
  { key: 'last_30d', label: 'Last 30 d' },
  { key: 'custom', label: 'Custom' },
] as const;
export type DetailPeriodKey = (typeof DETAIL_PERIODS)[number]['key'];

/** none: current period only; previous: the window just before; week: the same window a week earlier. */
export type DetailCompare = 'none' | 'previous' | 'week';

export interface CustomRange {
  /** Inclusive site dates, YYYY-MM-DD. */
  from: string;
  to: string;
}

export interface DetailPeriod extends ResolvedPeriod {
  key: DetailPeriodKey;
  /** "vs yesterday", "vs last week"; null without a comparison. */
  compareLabel: string | null;
  /** The offset (ms) that moves the previous window onto the current one. */
  shiftMs: number;
}

/** Dashboard preset to the detail's starting period and compare mode. */
export function fromPreset(
  preset: PeriodPreset,
  compare: CompareMode,
): { key: DetailPeriodKey; compare: DetailCompare } | null {
  switch (preset) {
    case 'today_over_yesterday':
      return { key: 'today', compare: 'previous' };
    case 'week_over_week':
    case 'this_week_over_last':
      return { key: 'this_week', compare: 'previous' };
    case 'today':
      return { key: 'today', compare: compare === 'previous' ? 'previous' : 'none' };
    case 'yesterday':
      return { key: 'yesterday', compare: compare === 'previous' ? 'previous' : 'none' };
    case 'this_week':
      return { key: 'this_week', compare: compare === 'previous' ? 'previous' : 'none' };
    case 'last_24h':
      return { key: 'last_24h', compare: compare === 'previous' ? 'previous' : 'none' };
    case 'last_7d':
      return { key: 'last_7d', compare: compare === 'previous' ? 'previous' : 'none' };
    case 'last_30d':
      return { key: 'last_30d', compare: compare === 'previous' ? 'previous' : 'none' };
    case 'this_month':
      return { key: 'this_month', compare: compare === 'previous' ? 'previous' : 'none' };
    // Redesign presets have no detail window yet: no silent mapping to another period.
    case 'last_month':
    case 'this_year':
    case 'last_12m_over_prev':
      return null;
  }
}

/** Epoch ms of site midnight for a YYYY-MM-DD string; null when it is not a date. */
export function parseSiteDate(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const t = siteMidnight(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(t) ? t : null;
}

export function toDateInput(ms: number): string {
  const p = siteParts(ms);
  return `${p.y}-${String(p.m + 1).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

export function defaultCustom(now: number): CustomRange {
  const today = startOfSiteDay(now);
  return { from: toDateInput(today - 6 * DAY), to: toDateInput(today) };
}

/** Whether a custom range is usable, and why not. */
export function customProblem(c: CustomRange): string | null {
  const a = parseSiteDate(c.from);
  const b = parseSiteDate(c.to);
  if (a === null || b === null) return 'Enter both dates.';
  if (b < a) return 'The end date is before the start date.';
  if ((b - a) / DAY + 1 > MAX_CUSTOM_DAYS) return `Choose at most ${MAX_CUSTOM_DAYS} days.`;
  return null;
}

function rangeFor(
  key: DetailPeriodKey,
  now: number,
  custom: CustomRange,
  cut?: PeriodCut,
): { cur: PeriodRange; prev: PeriodRange; grain: PeriodGrain } {
  const today = startOfSiteDay(now);
  // today, yesterday, this week and this month follow the production day of the site (F-1b)
  if (cut && key !== 'custom' && PRODUCTION_DAY_PRESETS.includes(key)) {
    const r = resolvePeriod(key, now, 'previous', cut);
    return { cur: r.current, prev: r.previous!, grain: r.grain };
  }
  switch (key) {
    case 'today':
      return {
        cur: { from: today, to: today + DAY, label: 'Today' },
        prev: { from: today - DAY, to: today, label: 'Yesterday' },
        grain: 'hour',
      };
    case 'yesterday':
      return {
        cur: { from: today - DAY, to: today, label: 'Yesterday' },
        prev: { from: today - 2 * DAY, to: today - DAY, label: 'Day before' },
        grain: 'hour',
      };
    case 'last_24h': {
      const end = startOfSiteHour(now) + HOUR;
      return {
        cur: { from: end - 24 * HOUR, to: end, label: 'Last 24 h' },
        prev: { from: end - 48 * HOUR, to: end - 24 * HOUR, label: 'Previous 24 h' },
        grain: 'hour',
      };
    }
    case 'last_7d':
      return {
        cur: { from: today - 6 * DAY, to: today + DAY, label: 'Last 7 d' },
        prev: { from: today - 13 * DAY, to: today - 6 * DAY, label: 'Previous 7 d' },
        grain: 'day',
      };
    case 'this_week': {
      const wk = startOfSiteWeek(now);
      return {
        cur: { from: wk, to: wk + 7 * DAY, label: 'This week' },
        prev: { from: wk - 7 * DAY, to: wk, label: 'Last week' },
        grain: 'day',
      };
    }
    case 'this_month': {
      const p = siteParts(now);
      const start = startOfSiteMonth(now);
      return {
        cur: { from: start, to: siteMidnight(p.y, p.m + 1, 1), label: 'This month' },
        prev: { from: siteMidnight(p.y, p.m - 1, 1), to: start, label: 'Last month' },
        grain: 'day',
      };
    }
    case 'last_30d':
      return {
        cur: { from: today - 29 * DAY, to: today + DAY, label: 'Last 30 d' },
        prev: { from: today - 59 * DAY, to: today - 29 * DAY, label: 'Previous 30 d' },
        grain: 'day',
      };
    case 'custom': {
      const a = parseSiteDate(custom.from) ?? today - 6 * DAY;
      const b = Math.max(a, parseSiteDate(custom.to) ?? today);
      const days = Math.min(MAX_CUSTOM_DAYS, Math.round((b - a) / DAY) + 1);
      const end = a + days * DAY;
      return {
        cur: {
          from: a,
          to: end,
          label: days === 1 ? custom.from : `${custom.from} to ${custom.to}`,
        },
        prev: { from: a - days * DAY, to: a, label: `Previous ${days} d` },
        grain: days <= 2 ? 'hour' : 'day',
      };
    }
  }
}

const COMPARE_NAME: Partial<Record<DetailPeriodKey, string>> = {
  today: 'vs yesterday',
  yesterday: 'vs the day before',
  this_week: 'vs last week',
  this_month: 'vs last month',
  last_24h: 'vs the previous 24 h',
  last_7d: 'vs the previous 7 d',
  last_30d: 'vs the previous 30 d',
};

/** Can the "same window a week earlier" comparison be offered (hourly windows only)? */
export const weekCompareAllowed = (key: DetailPeriodKey) =>
  key === 'today' || key === 'yesterday' || key === 'last_24h';

export function resolveDetailPeriod(
  key: DetailPeriodKey,
  now: number,
  compare: DetailCompare = 'none',
  custom: CustomRange = defaultCustom(now),
  cut?: PeriodCut,
): DetailPeriod {
  const { cur, prev, grain } = rangeFor(key, now, custom, cut);
  // the cut is used only when the window really was cut on the production day
  const production = !!cut && key !== 'custom' && PRODUCTION_DAY_PRESETS.includes(key);
  const step = grain === 'hour' ? HOUR : DAY;
  const week = compare === 'week' && weekCompareAllowed(key);
  const previous: PeriodRange | null =
    compare === 'none'
      ? null
      : week
        ? { from: cur.from - 7 * DAY, to: cur.to - 7 * DAY, label: 'Same day last week' }
        : prev;
  const buckets = production
    ? productionBucketStarts(cur.from, cur.to, grain, cut!)
    : bucketStarts(cur.from, cur.to, grain);
  const inProgressIndex =
    now >= cur.from && now < cur.to
      ? production
        ? buckets.reduce((a, b, i) => (b <= now ? i : a), 0)
        : Math.floor((now - cur.from) / step)
      : -1;
  return {
    // nominal preset: the dashboard hooks only read grain, buckets and ranges
    preset: 'today_over_yesterday',
    key,
    label: cur.label,
    grain,
    now,
    from: cur.from,
    current: cur,
    previous,
    buckets,
    inProgressIndex,
    cut: production ? cut! : null,
    needsSubHourData: production
      ? periodNeedsSubHourData(cut!, Math.min(cur.from, previous?.from ?? cur.from), cur.to)
      : false,
    compareLabel: previous
      ? week
        ? 'vs same day last week'
        : (COMPARE_NAME[key] ?? 'vs previous period')
      : null,
    shiftMs: previous ? cur.from - previous.from : 0,
  };
}
