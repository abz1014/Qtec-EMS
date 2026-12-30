import type { AlarmDto, AlarmPriority, AlarmV2Dto } from '@qtech-ems/contracts';
import { isCountedAd3 } from '@/shared/alarms/counts';
import { alarmMessage } from '@/shared/alarms/message';
import { fmtNumber } from '@/shared/lib/format';
import type { Overview } from '@/shared/api/types';
import { isDisplayable } from '@/shared/lib/quality';
import { toKw } from '@/features/dashboards/gadgets/model';

/** What the diagram shows of one meter. Readings are null when the meter is offline or the value is not displayable. */
export interface MeterLive {
  online: boolean;
  lastSeen: string | null;
  kw: number | null;
  /** Line-to-line voltage (average of the three). */
  vll: number | null;
  iAvg: number | null;
  pf: number | null;
  /** Power or average current is older than expected (quality 1). */
  late?: boolean;
  /** Why the power or the current is missing on an online meter. */
  kwNote?: 'not measured' | 'bad value';
  iNote?: 'not measured' | 'bad value';
  /** The displayable currents by tag (`i_a`, `i_avg`, ...), for the alarm that watches one of them. */
  currents?: Readonly<Record<string, number>>;
}

export type LiveMap = ReadonlyMap<string, MeterLive>;

/** Overview (live values already merged in) -> per device readings. An offline meter has no readings. */
export function liveMapOf(overview: Overview | undefined): Map<string, MeterLive> {
  const out = new Map<string, MeterLive>();
  for (const d of overview?.devices ?? []) {
    const read = (key: string): number | null => {
      if (!d.online) return null;
      const v = d.values[key];
      return v && isDisplayable(v.quality, v.value) ? v.value : null;
    };
    const noteOf = (key: string, shown: number | null) => {
      if (!d.online || shown !== null) return undefined;
      return d.values[key] ? ('bad value' as const) : ('not measured' as const);
    };
    // W and MW meters are shown in kW, as on the device page; an unknown unit gives no figure
    const p = read('p_total');
    const kw = p === null ? null : toKw(p, d.values['p_total']?.unit ?? null);
    const iAvg = read('i_avg');
    const currents: Record<string, number> = {};
    for (const key of Object.keys(d.values)) {
      const v = key.startsWith('i_') ? read(key) : null;
      if (v !== null) currents[key] = v;
    }
    const kwNote = noteOf('p_total', kw);
    const iNote = noteOf('i_avg', iAvg);
    out.set(d.id, {
      online: d.online,
      lastSeen: d.last_seen,
      kw,
      vll: read('v_ll_avg'),
      iAvg,
      pf: read('pf_total'),
      late:
        (kw !== null && d.values['p_total']?.quality === 1) ||
        (iAvg !== null && d.values['i_avg']?.quality === 1),
      ...(kwNote ? { kwNote } : {}),
      ...(iNote ? { iNote } : {}),
      currents,
    });
  }
  return out;
}

const onlineOf = (live: LiveMap, id: string): MeterLive | null => {
  const l = live.get(id);
  return l && l.online ? l : null;
};

/** Sum of kW over the online meters of `ids`; null when none is online (shown as a dash). Ids are never repeated. */
export function sumKw(ids: readonly string[], live: LiveMap): number | null {
  let total = 0;
  let n = 0;
  for (const id of new Set(ids)) {
    const l = onlineOf(live, id);
    if (l && l.kw !== null) {
      total += l.kw;
      n += 1;
    }
  }
  return n ? total : null;
}

export interface BusVoltage {
  value: number | null;
  /** Online meters behind the value. */
  n: number;
}

/** DEV-003: bus voltage = average of the online meters on the bus; no online meter gives null (a dash). */
export function busVoltage(ids: readonly string[], live: LiveMap): BusVoltage {
  let total = 0;
  let n = 0;
  for (const id of new Set(ids)) {
    const l = onlineOf(live, id);
    if (l && l.vll !== null) {
      total += l.vll;
      n += 1;
    }
  }
  return { value: n ? total / n : null, n };
}

/** Whether a voltage is written "0 V" where it is written in whole volts. */
const writesZero = (v: number) => Math.round(v) === 0;

/**
 * The one rule for what a bus or an area may not say; `onIt` is every meter drawn on it. An average that is written
 * "0 V" is given only while none of them reads a voltage; else it is not known (null with n > 0). And with no average
 * at all, "no meter online" (n = 0) stands only while none of them is online, with or without a voltage reading; else
 * it is not known too. Any other average is left as it is.
 */
export function zeroOnlyIfDead(b: BusVoltage, onIt: readonly string[], live: LiveMap): BusVoltage {
  if (b.value === null) {
    const online = b.n ? 0 : [...new Set(onIt)].filter((id) => onlineOf(live, id)).length;
    return online ? { value: null, n: online } : b;
  }
  if (!writesZero(b.value)) return b;
  const reads = onIt.some((id) => {
    const v = onlineOf(live, id)?.vll;
    return v != null && !writesZero(v);
  });
  return reads ? { value: null, n: b.n } : b;
}

/**
 * Owner decision: the voltage of a bus from its MAIN meters leaves out a supply that shows none: a meter at exactly
 * 0 V, while another one reads something else. A fraction of a volt is not an exact 0 and is not left out: beside
 * others it pulls the average down (396, 396 and 0.3 give 264 V). Where the result would be written "0 V", it needs
 * EVERY source on the bus to have a main meter (`unmetered` counts those without one) and every one of them online,
 * and `zeroOnlyIfDead` over the main meters and `others` (all drawn below on the bus); else it is not known: missing
 * is never dead. The voltage of those others is never used as the bus's.
 */
export function mainsVoltage(
  ids: readonly string[],
  live: LiveMap,
  unmetered = 0,
  others: readonly string[] = [],
): BusVoltage {
  const showing = ids.filter((id) => onlineOf(live, id)?.vll !== 0);
  const rest = busVoltage(showing, live);
  if (rest.value !== null && !writesZero(rest.value)) return rest;
  const all = busVoltage(ids, live);
  if (unmetered || all.n < new Set(ids).size)
    return zeroOnlyIfDead({ value: null, n: all.n }, [...ids, ...others], live);
  return zeroOnlyIfDead(rest.n ? rest : all, [...ids, ...others], live);
}

export const fmtKwText = (v: number | null): string => (v === null ? '—' : `${fmtNumber(v, 1)} kW`);
export const fmtVoltText = (v: number | null): string =>
  v === null ? '—' : `${fmtNumber(v, 1)} V`;

/** "Bus voltage: avg of 3 meters". */
export function busTitle(b: BusVoltage): string {
  if (b.n === 0) return 'Bus voltage: no meter online';
  if (b.value === null) return 'Bus voltage: not known';
  return `Bus voltage: avg of ${b.n} ${b.n === 1 ? 'meter' : 'meters'}`;
}

export type BadgeLetter = 'H' | 'M' | 'L';
/** The alarm a meter shows first: the highest priority, and among equals the one that started last. */
export interface LeadingAlarm {
  id: string;
  priority: AlarmPriority;
  message: string;
  ruleType: string;
  tagKey: string | null;
  direction: AlarmV2Dto['direction'];
  state: AlarmV2Dto['state'];
  acknowledged: boolean;
  startedAt: string;
  /** The reading and the limit of the alarm rule, as `GET /alarms` gives them; null when the alarm has none. */
  lastValue: number | null;
  peakValue: number | null;
  threshold: number | null;
  unit: string;
}
export interface MeterBadge {
  priority: AlarmPriority;
  letter: BadgeLetter;
  count: number;
  lead: LeadingAlarm;
}

const RANK: Record<string, number> = { low: 1, medium: 2, high: 3 };
const LETTER: Record<string, BadgeLetter> = { high: 'H', medium: 'M', low: 'L' };

const leads = (a: AlarmV2Dto, cur: LeadingAlarm): boolean => {
  const d = (RANK[a.priority] ?? 0) - (RANK[cur.priority] ?? 0);
  return d > 0 || (d === 0 && Date.parse(a.startedAt) > Date.parse(cur.startedAt));
};

const leadingOf = (a: AlarmV2Dto): LeadingAlarm => ({
  id: a.id,
  priority: a.priority as AlarmPriority,
  message: alarmMessage(a),
  ruleType: a.ruleType,
  tagKey: a.tagKey,
  direction: a.direction,
  state: a.state,
  acknowledged: a.acknowledgedAt !== null,
  startedAt: a.startedAt,
  lastValue: a.lastValue,
  peakValue: a.peakValue,
  threshold: a.threshold,
  unit: a.unit,
});

/**
 * Per meter badge, counted per AD-B3: an alarm counts while it is active (acknowledged or not) or returned to
 * normal and still unacknowledged; shelved ones and `info` do not. An alarm listed twice counts once. The badge
 * shows the priority of the leading alarm, which is the highest of the meter.
 */
export function meterBadgesAd3(
  items: readonly AlarmV2Dto[],
  now = Date.now(),
): Map<string, MeterBadge> {
  const counts = new Map<string, number>();
  const lead = new Map<string, LeadingAlarm>();
  const seen = new Set<string>();
  for (const a of items) {
    if (a.deviceId === null || seen.has(a.id)) continue;
    seen.add(a.id);
    if (!isCountedAd3(a, now)) continue;
    counts.set(a.deviceId, (counts.get(a.deviceId) ?? 0) + 1);
    const cur = lead.get(a.deviceId);
    if (!cur || leads(a, cur)) lead.set(a.deviceId, leadingOf(a));
  }
  const out = new Map<string, MeterBadge>();
  for (const [id, l] of lead)
    out.set(id, {
      priority: l.priority,
      letter: LETTER[l.priority]!,
      count: counts.get(id)!,
      lead: l,
    });
  return out;
}

/** Alarms that would count but are shelved, per meter: the hover box tells them, nothing else does. */
export function shelvedByMeter(
  items: readonly AlarmV2Dto[],
  now = Date.now(),
): Map<string, number> {
  const out = new Map<string, number>();
  const seen = new Set<string>();
  for (const a of items) {
    if (a.deviceId === null || seen.has(a.id)) continue;
    seen.add(a.id);
    // counted when not shelved, and not counted now: shelved
    if (!isCountedAd3(a, now) && isCountedAd3({ ...a, shelvedUntil: null }, now))
      out.set(a.deviceId, (out.get(a.deviceId) ?? 0) + 1);
  }
  return out;
}

/** "7h 39m" or "2d 3h 05m": time since an alarm started. */
export function sinceText(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  const d = Math.floor(m / 1440);
  const hh = Math.floor((m % 1440) / 60);
  const mm = m % 60;
  return `${d ? `${d}d ` : ''}${hh}h ${mm}m`;
}

/** Newest first. */
export function sortVoltageAlarms(items: readonly AlarmDto[]): AlarmDto[] {
  return items
    .filter((a) => a.kind === 'voltage_ln')
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
}

/** "Extruder B2 · Voltage L-N low (phase B) · 94 %": who and what; plain text, escaped by React. */
export function voltageAlarmLine(a: AlarmDto, deviceName: string): string {
  const d = a.detail;
  const message =
    typeof d['message'] === 'string'
      ? d['message']
      : `Voltage ${a.direction}${typeof d['phase'] === 'string' ? ` (phase ${d['phase']})` : ''}`;
  const nominal = typeof d['nominal'] === 'number' ? (d['nominal'] as number) : null;
  const direct = (a as { magnitudePct?: number | null }).magnitudePct;
  const pct =
    typeof direct === 'number'
      ? direct
      : nominal && a.peakValue !== null
        ? (a.peakValue / nominal) * 100
        : null;
  return `${deviceName} · ${message}${pct !== null ? ` · ${fmtNumber(pct, 0)} %` : ''}`;
}

/** Retired meters are excluded everywhere, history included: drop alarms raised by a retired device. */
export function withoutRetired(
  items: readonly AlarmDto[],
  retiredDeviceIds: ReadonlySet<string>,
): AlarmDto[] {
  return items.filter((a) => a.deviceId === null || !retiredDeviceIds.has(a.deviceId));
}
