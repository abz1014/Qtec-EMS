import {
  DEFAULT_CALENDAR_RULE,
  SITE_TIMEZONE,
  averageBasis,
  meterHoursOf,
  type AverageUnit,
  type CalendarCut,
  type EnergyBucket,
} from '@qtech-ems/contracts';
import { bucketKwh } from '@/features/energy/model';
import { json } from './types';

export const DEFAULT_MOCK_CUT: CalendarCut = {
  rules: [DEFAULT_CALENDAR_RULE],
  timeZone: SITE_TIMEZONE,
};

/** One meter's hour-grain series, or null when the meter is unknown. */
export type HourlyOf = (
  deviceId: string,
  tagKey: string,
  from: number,
  to: number,
) => { unit: string | null; series: EnergyBucket[] } | null;

const bad = (message: string) => json({ statusCode: 400, error: 'Bad Request', message }, 400);

/** GET /energy/average from the mock hour series and the contracts calculation (the API's `EnergyAverageService`). */
export function averageResponse(
  q: URLSearchParams,
  hourlyOf: HourlyOf,
  cut: CalendarCut,
  clock: number,
): Response {
  const from = Date.parse(q.get('from') ?? '');
  const to = Date.parse(q.get('to') ?? '');
  const unit = q.get('unit') as AverageUnit | null;
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return bad('bad range');
  if (unit !== 'hour' && unit !== 'day' && unit !== 'month') return bad('bad unit');
  const ids = q.getAll('deviceId').flatMap((s) => s.split(','));
  if (ids.length === 0) return bad('deviceId is required');
  const tagKey = q.get('tagKey') ?? 'e_act_del';
  const nowParam = Date.parse(q.get('now') ?? '');
  const now = Number.isFinite(nowParam) ? nowParam : clock;
  const meters = ids.map((id) => {
    const h = hourlyOf(id, tagKey, from, Math.min(to, now));
    return h
      ? meterHoursOf(
          [{ deviceId: id, tagKey, unit: h.unit, series: h.series }],
          id,
          tagKey,
          bucketKwh,
        )
      : new Map();
  });
  return json(averageBasis({ unit, meters, from, to, now, cut }));
}
