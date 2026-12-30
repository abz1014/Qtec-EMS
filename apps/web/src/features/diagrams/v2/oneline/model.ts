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

/**
 * The total of the meters' power (owner decision): null as soon as one of them is offline or gives no kW, so that a
 * lost value never counts as 0; null for no meter too. A meter listed twice counts once.
 */
export function sumKw(ids: readonly string[], live: LiveMap): number | null {
  let total = 0;
  const meters = new Set(ids);
  for (const id of meters) {
    const kw = onlineOf(live, id)?.kw ?? null;
    if (kw === null) return null;
    total += kw;
  }
  return meters.size ? total : null;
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
 * The one voltage of a bus or an area (owner decisions): the average of `ids`, the meters that speak for it (the main
 * meters of a bus, else what hangs from it). `onIt` is the other meters drawn on it: their readings are never averaged
 * into it. A meter that reads less than half of the highest reading of all of them is left out; exactly half stays
 * in. `unmetered` is given for a bus with main meters only: its sources without one.
 *
 * Missing is never dead. "0 V" stands only where no meter on it reads as much as 1 V, and, on a bus with main meters,
 * every source has one and all of them read. Else, and where every meter of `ids` is left out, it is not known (null
 * with n > 0); "no meter online" (n = 0) stands only while none of them is online, with or without a voltage reading.
 */
export function shownVoltage(
  ids: readonly string[],
  live: LiveMap,
  onIt: readonly string[],
  unmetered?: number,
): BusVoltage {
  const all = [...new Set([...ids, ...onIt])];
  const read = (id: string) => onlineOf(live, id)?.vll ?? null;
  const highest = Math.max(0, ...all.map((id) => read(id) ?? 0));
  const used = busVoltage(
    ids.filter((id) => (read(id) ?? -1) >= highest / 2),
    live,
  );
  if (used.value !== null && !writesZero(used.value)) return used;
  const averaged = busVoltage(ids, live);
  const dead =
    used.value !== null &&
    writesZero(highest) &&
    (unmetered === undefined || (unmetered === 0 && averaged.n === new Set(ids).size));
  if (dead) return used;
  return { value: null, n: averaged.n || all.filter((id) => onlineOf(live, id)).length };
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
/**
 * The alarm a meter shows first: one that is still active before one that has ended; then the highest priority,
 * and among equals the one that started last.
 */
export interface LeadingAlarm {
  id: string;
  priority: AlarmPriority;
  message: string;
  ruleType: string;
  tagKey: string | null;
  /** `detail.phase`, the field the Alarms page writes the phase from (L1, L2, L3, N or avg); absent when none. */
  phase?: string;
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
  const running = Number(a.state === 'active') - Number(cur.state === 'active');
  if (running !== 0) return running > 0;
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
  ...(typeof a.detail?.['phase'] === 'string' ? { phase: a.detail['phase'] } : {}),
});

/**
 * Per meter badge, counted per AD-B3: an alarm counts while it is active (acknowledged or not) or returned to
 * normal and still unacknowledged; shelved ones and `info` do not. An alarm listed twice counts once. The badge
 * shows the priority of the leading alarm: the highest among those still active, or, when none is, the highest of
 * the meter. The count is of all of them.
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
