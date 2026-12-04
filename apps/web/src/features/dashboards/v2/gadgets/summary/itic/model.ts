import type { AlarmDto, AlarmExtremeFields } from '@qtech-ems/contracts';
import { dayTime } from '@/features/dashboards/gadgets/model';

export type VoltageEvent = AlarmDto & AlarmExtremeFields;

/** Event length in seconds: the API's `durationS`, else cleared minus raised. null while the event is active. */
export function eventDurationS(a: VoltageEvent): number | null {
  if (a.durationS !== undefined && a.durationS !== null) return a.durationS;
  if (!a.clearedAt) return null;
  const s = (Date.parse(a.clearedAt) - Date.parse(a.startedAt)) / 1000;
  return Number.isFinite(s) && s >= 0 ? s : null;
}

/** Magnitude as % of nominal: the API's `magnitudePct`, else the furthest reading over the rule's nominal. */
export function eventMagnitudePct(a: VoltageEvent): number | null {
  if (a.magnitudePct !== undefined && a.magnitudePct !== null) return a.magnitudePct;
  const nominal = a.detail?.nominal;
  const v = a.extremeValue ?? a.peakValue;
  return typeof nominal === 'number' && nominal > 0 && v !== null && v !== undefined
    ? (v / nominal) * 100
    : null;
}

/** Escapes text for the chart tooltip, which the preset renders as HTML. */
export const escapeHtml = (s: string): string =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

/** Outside the ITIC (CBEMA) envelope: the mockup's step limits. */
export function outsideEnvelope(durationS: number, pct: number): boolean {
  const lo = durationS < 0.5 ? 70 : durationS < 10 ? 80 : 90;
  const hi = durationS < 0.5 ? 120 : 110;
  return pct < lo || pct > hi;
}

export interface IticPoint {
  durationS: number;
  pct: number;
  name: string;
  outside: boolean;
}

/** Plot points of the closed voltage events in [from, to). Events without a duration or magnitude cannot be placed. */
export function toIticPoints(
  events: VoltageEvent[],
  from: number,
  to: number,
  meterName: (id: string | null) => string,
): IticPoint[] {
  return events.flatMap((a) => {
    const t = Date.parse(a.startedAt);
    const d = eventDurationS(a);
    const pct = eventMagnitudePct(a);
    if (t < from || t >= to || d === null || d <= 0 || pct === null) return [];
    return [
      {
        durationS: d,
        pct: +pct.toFixed(1),
        name: escapeHtml(`${meterName(a.deviceId)} - ${dayTime(t)}`),
        outside: outsideEnvelope(d, pct),
      },
    ];
  });
}
