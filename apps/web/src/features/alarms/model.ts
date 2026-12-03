import {
  ALARM_KIND_INFO,
  type AlarmDto,
  type AlarmKind,
  type AlarmPriority,
} from '@qtech-ems/contracts';
import type { ShapeKind } from '@/design';
import { fmtNumber } from '@/shared/lib/format';

export const PRIORITY_ORDER: AlarmPriority[] = ['high', 'medium', 'low'];

export const PRIORITY_META: Record<
  AlarmPriority,
  { label: string; tone: ShapeKind; color: string }
> = {
  high: { label: 'High', tone: 'bad', color: 'var(--bad)' },
  medium: { label: 'Medium', tone: 'warn', color: 'var(--warn)' },
  low: { label: 'Low', tone: 'info', color: 'var(--info)' },
};

const DECIMALS: Record<string, number> = { V: 1, Hz: 2, '%': 1, '': 2 };

/** "203.4 V", "49.31 Hz", "0.88", "93.3 %". */
export function fmtValue(v: number | null, unit: string): string {
  if (v === null) return '—';
  const n = fmtNumber(v, DECIMALS[unit] ?? 1);
  return unit === '' ? n : `${n} ${unit}`;
}

export interface AlarmText {
  title: string;
  cause: string;
  action: string;
}

/** Plain-language title, cause and what to do, built from the alarm's own numbers. */
export function describeAlarm(a: AlarmDto): AlarmText {
  const limit = fmtValue(a.threshold, a.unit);
  const peak = fmtValue(a.peakValue, a.unit);
  const nominal = typeof a.detail['nominal'] === 'number' ? (a.detail['nominal'] as number) : null;
  switch (a.kind) {
    case 'voltage_ln': {
      const phase =
        typeof a.detail['phase'] === 'string' ? `Phase ${a.detail['phase']}` : 'Voltage';
      const low = a.direction === 'low';
      return {
        title: low ? 'Undervoltage' : 'Overvoltage',
        cause: `${phase} went ${low ? 'down' : 'up'} to ${peak}, ${low ? 'below' : 'above'} the ${limit} limit${nominal ? ` (nominal ${nominal} V)` : ''}.`,
        action: low
          ? 'Check the incoming supply and the upstream breaker. If only this meter is low, check its voltage wiring.'
          : 'Check the incoming supply and the transformer tap. Sensitive loads may need protecting.',
      };
    }
    case 'frequency': {
      const low = a.direction === 'low';
      return {
        title: low ? 'Low frequency' : 'High frequency',
        cause: `Frequency reached ${peak}, ${low ? 'below' : 'above'} the ${limit} limit.`,
        action: 'Usually a grid or generator problem. Check the source feeding this meter.',
      };
    }
    case 'power_factor':
      return {
        title: 'Low power factor',
        cause: `Power factor fell to ${peak}, under the ${limit} minimum.`,
        action:
          'Check the capacitor bank or reactive compensation. A low value can add a utility penalty.',
      };
    case 'demand_mdi':
      return {
        title: 'Demand near the contract limit',
        cause: `Demand reached ${peak} of the contract maximum, above the ${limit} alert level.`,
        action: 'Shed non-essential load before the demand interval ends to avoid a penalty.',
      };
    case 'comm_loss':
      return {
        title: 'Communication lost',
        cause: 'The meter stopped answering, so its readings are not being recorded.',
        action:
          'Check the meter power, the gateway and the network cable, then its Modbus settings.',
      };
  }
}

/** The tag to open on the device trend for this alarm. */
export function trendTag(kind: AlarmKind): string {
  switch (kind) {
    case 'voltage_ln':
      return 'v_ln_avg';
    case 'frequency':
      return 'freq';
    case 'power_factor':
      return 'pf_total';
    default:
      return 'p_total';
  }
}

export const kindLabel = (k: AlarmKind): string => ALARM_KIND_INFO[k].label;

/** "12 min", "3 h 05 min", "2 d 4 h": how long an alarm lasted (or has been active). */
export function fmtDuration(fromIso: string, toMs: number): string {
  const s = Math.max(0, Math.round((toMs - Date.parse(fromIso)) / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ${String(m % 60).padStart(2, '0')} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

export interface MeterAlarmBadge {
  /** Highest priority among the meter's active, unacknowledged alarms. */
  priority: AlarmPriority;
  count: number;
}

/** Per meter: its active alarms nobody acknowledged yet, with the highest priority (for the diagram badge). */
export function meterAlarmBadges(items: readonly AlarmDto[]): Map<string, MeterAlarmBadge> {
  const out = new Map<string, MeterAlarmBadge>();
  for (const a of items) {
    if (a.state !== 'active' || a.acknowledgedAt !== null || a.deviceId === null) continue;
    const cur = out.get(a.deviceId);
    if (!cur) out.set(a.deviceId, { priority: a.priority, count: 1 });
    else {
      cur.count += 1;
      if (PRIORITY_ORDER.indexOf(a.priority) < PRIORITY_ORDER.indexOf(cur.priority))
        cur.priority = a.priority;
    }
  }
  return out;
}

/** /alarms/active filtered to one meter. */
export const activeAlarmsHref = (deviceId: string) =>
  `/alarms/active?deviceId=${encodeURIComponent(deviceId)}`;
