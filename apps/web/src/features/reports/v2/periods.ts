import {
  resolvePeriod,
  siteParts,
  startOfSiteDay,
  startOfSiteWeek,
  type PeriodPreset,
} from '@qtech-ems/contracts';
import { GADGET_PERIOD_LABELS, siteDate } from '@/design/gadget/periodText';
import { customRange } from '@/features/energy/model';
import type { EnergyGrain } from '@/shared/api/types';

const DAY = 86_400_000;

/** Period presets of the mockup's report parameter card, in its order. */
export const REPORT_PRESETS = [
  'today',
  'yesterday',
  'last_7d',
  'last_30d',
  'this_month',
  'last_month',
  'this_year',
] as const satisfies readonly PeriodPreset[];
export type ReportPresetId = (typeof REPORT_PRESETS)[number] | 'custom';

export const REPORT_PRESET_OPTIONS: { value: ReportPresetId; label: string }[] = [
  ...REPORT_PRESETS.map((p) => ({ value: p as ReportPresetId, label: GADGET_PERIOD_LABELS[p] })),
  { value: 'custom', label: 'Custom range' },
];

export const presetText = (p: string): string =>
  p === 'custom' ? 'Custom range' : (GADGET_PERIOD_LABELS[p as PeriodPreset] ?? p);

/** Longest span (days) the hourly rollup is offered for (mockup: "limited to 7 days"). */
export const MAX_HOURLY_DAYS = 7;

export interface ReportRange {
  from: number;
  /** Exclusive. */
  to: number;
}

/** Site-time range of a preset or of two inclusive site dates; null when the custom dates are invalid. */
export function reportRange(
  preset: ReportPresetId,
  now: number,
  custom?: { from: string; to: string },
): ReportRange | null {
  if (preset === 'custom') return custom ? customRange(custom.from, custom.to) : null;
  const c = resolvePeriod(preset, now).current;
  return { from: c.from, to: c.to };
}

/** Where a still-running period stops for display and the "period so far" (the end of today). */
export const clampToToday = (r: ReportRange, now: number): ReportRange => ({
  from: r.from,
  to: Math.max(r.from + DAY, Math.min(r.to, startOfSiteDay(now) + DAY)),
});

/** Rollup is hourly only up to a week; a longer span falls back to daily (the mockup tells the user). */
export function effectiveRollup(range: ReportRange, rollup: EnergyGrain): EnergyGrain {
  return rollup === 'hour' && range.to - range.from > MAX_HOURLY_DAYS * DAY ? 'day' : rollup;
}

/** "03 Dec 2026" or "04 Nov 2026 to 03 Dec 2026" for the period of a range (end is exclusive). */
export function rangeText(from: number, to: number): string {
  const a = from;
  const b = to - DAY;
  return a >= b ? siteDate(a) : `${siteDate(a)} to ${siteDate(b)}`;
}

/** Monday-based ISO week number (1-53) of the site date of `ms`. */
export function isoWeek(ms: number): { year: number; week: number } {
  const mon = startOfSiteWeek(ms);
  const thu = mon + 3 * DAY;
  const year = siteParts(thu).y;
  const jan4 = Date.UTC(year, 0, 4) - 5 * 3_600_000;
  const week1Mon = startOfSiteWeek(jan4);
  return { year, week: Math.round((mon - week1Mon) / (7 * DAY)) + 1 };
}

/** True when the range is exactly one Monday to Sunday week. */
export const isWholeWeek = (r: ReportRange): boolean =>
  r.to - r.from === 7 * DAY && startOfSiteWeek(r.from) === r.from;

/** Name part of a saved run: the preset label, "Week 48", "November 2026" or the date range. */
export function periodName(preset: string, r: ReportRange): string {
  if (preset !== 'custom') return presetText(preset);
  if (isWholeWeek(r)) return `Week ${isoWeek(r.from).week}`;
  return rangeText(r.from, r.to);
}
