import {
  siteParts,
  type PeriodGrain,
  type PeriodPreset,
  type ResolvedPeriod,
} from '@qtech-ems/contracts';
import {
  buildPeriodCompare,
  type PeriodCompareData,
} from '@/features/dashboards/gadgets/PeriodCompare';
import { dayLabel } from '@/features/dashboards/gadgets/model';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const QUANTITY_TAG = { kwh: 'e_act_del', kvarh: 'e_react_del' } as const;
export type Quantity = keyof typeof QUANTITY_TAG;

/** The doc option (`PeriodCompareOptions.quantity`); anything unknown reads kWh. */
export const quantityOf = (options: unknown): Quantity =>
  (options as { quantity?: unknown } | null)?.quantity === 'kvarh' ? 'kvarh' : 'kwh';

const DAY = 86_400_000;

/**
 * Axis label of a bucket (mockup `EMS.periods.compare`): weekday name for day buckets of a window up to a
 * week, month name for month buckets, otherwise "3 Dec" (days) or the hour.
 */
export function axisLabel(ts: number, grain: PeriodGrain, spanMs: number): string {
  const p = siteParts(ts);
  if (grain === 'day' && spanMs <= 7 * DAY) return WEEKDAYS[p.wd]!;
  if (grain === 'month') return MONTHS[p.m]!;
  if (grain === 'hour') return String(p.h).padStart(2, '0');
  return `${p.d} ${MONTHS[p.m]}`;
}

/** Comparison presets that mean week over week (the contracts treat the mockup id as an alias). */
const WEEKLY: PeriodPreset[] = ['week_over_week', 'this_week_over_last'];

export type CompareModel = PeriodCompareData & { quantity: Quantity };

/** Pure: align current and previous energy of the meters onto the period axes (the shared v1 model, mockup labels). */
export function buildCompare(
  period: ResolvedPeriod,
  tagKey: string,
  quantity: Quantity,
  ids: string[],
  current: Parameters<typeof buildPeriodCompare>[2],
  previous: Parameters<typeof buildPeriodCompare>[3],
): CompareModel {
  const normalised = WEEKLY.includes(period.preset)
    ? { ...period, preset: 'week_over_week' as const }
    : period;
  const d = buildPeriodCompare({ period: normalised, measurement: tagKey }, ids, current, previous);
  const span = period.current.to - period.current.from;
  return {
    ...d,
    quantity,
    categories: period.buckets.map((t) => axisLabel(t, period.grain, span)),
    csvLabels: period.buckets.map((t) =>
      period.grain === 'month' ? `${MONTHS[siteParts(t).m]} ${siteParts(t).y}` : dayLabel(t),
    ),
  };
}
