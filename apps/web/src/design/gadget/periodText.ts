import {
  productionDayAt,
  resolvePeriod,
  siteParts,
  startsProductionDay,
  type PeriodCut,
  type PeriodPreset,
} from '@qtech-ems/contracts';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Dropdown texts of the mockup (`EMS.periods.label`); the two comparison presets use the short forms. */
export const GADGET_PERIOD_LABELS: Record<PeriodPreset, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  this_week_over_last: 'Week over Week',
  week_over_week: 'Week over Week',
  today_over_yesterday: 'Today over Yesterday',
  last_12m_over_prev: 'Last 12 Months',
  last_24h: 'Last 24 Hours',
  last_7d: 'Last 7 Days',
  last_30d: 'Last 30 Days',
  this_week: 'This Week',
  this_month: 'This Month',
  last_month: 'Last Month',
  this_year: 'This Year',
};

/** Long forms for the select tooltip (mockup `select.title`). */
export const GADGET_PERIOD_TITLES: Record<PeriodPreset, string> = {
  ...GADGET_PERIOD_LABELS,
  this_week_over_last: 'This Week over Last Week',
  week_over_week: 'This Week over Last Week',
  last_12m_over_prev: 'Last 12 Months over Previous',
};

/** `03 Dec 2026` for a site-local calendar day. */
export function siteDate(ms: number): string {
  const p = siteParts(ms);
  return `${String(p.d).padStart(2, '0')} ${MON[p.m]} ${p.y}`;
}

/**
 * Range shown under a gadget title: the period so far, from the first day of the window (the comparison
 * window for "over" presets) to the last day that has started, in site time. Mockup: `p.subtitle`.
 */
export function periodRangeText(preset: PeriodPreset, now: number, cut?: PeriodCut | null): string {
  const r = resolvePeriod(preset, now, 'none', cut ?? undefined);
  const start = (r.previous ?? r.current).from;
  const lastDay = Math.max(start, Math.min(r.current.to - 1, now));
  // A range cut on the production day is labelled by the date each production day STARTS (06:00 on the 17th to 06:00
  // on the 18th is "17 Dec"), not by the calendar date of the instant 05:59 the next morning.
  const production = !!cut && startsProductionDay(cut, start);
  const label = (ms: number) =>
    production ? labelDate(productionDayAt(cut.rules, cut.timeZone, ms).label) : siteDate(ms);
  const a = label(start);
  const b = label(lastDay);
  return a === b ? a : `${a} – ${b}`;
}

/** `2026-12-17` (a production day label) as `17 Dec 2026`. */
function labelDate(label: string): string {
  const [y, m, d] = label.split('-').map(Number);
  return `${String(d).padStart(2, '0')} ${MON[(m ?? 1) - 1]} ${y}`;
}

export const SITE_TZ_LABEL = 'Pakistan Time';

/** Full subtitle: range plus " (Pakistan Time)" unless `tz` is false; `tz` as a string replaces the label. */
export function periodSubtitle(
  preset: PeriodPreset,
  now: number,
  tz: boolean | string = true,
  cut?: PeriodCut | null,
): string {
  const range = periodRangeText(preset, now, cut);
  if (tz === false) return range;
  return `${range} (${typeof tz === 'string' ? tz : SITE_TZ_LABEL})`;
}
