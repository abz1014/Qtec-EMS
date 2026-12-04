import type { AlarmDto, AlarmPriority } from '@qtech-ems/contracts';
import { fmtNumber } from '@/shared/lib/format';
import type { Overview } from '@/shared/api/types';
import { isDisplayable } from '@/shared/lib/quality';

/** What the diagram shows of one meter. Readings are null when the meter is offline or the value is not displayable. */
export interface MeterLive {
  online: boolean;
  lastSeen: string | null;
  kw: number | null;
  /** Line-to-line voltage (average of the three). */
  vll: number | null;
  iAvg: number | null;
  pf: number | null;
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
    out.set(d.id, {
      online: d.online,
      lastSeen: d.last_seen,
      kw: read('p_total'),
      vll: read('v_ll_avg'),
      iAvg: read('i_avg'),
      pf: read('pf_total'),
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

export const fmtKwText = (v: number | null): string => (v === null ? '—' : `${fmtNumber(v, 1)} kW`);
export const fmtVoltText = (v: number | null): string =>
  v === null ? '—' : `${fmtNumber(v, 1)} V`;

/** "Bus voltage: avg of 3 meters". */
export function busTitle(b: BusVoltage): string {
  return b.n === 0
    ? 'Bus voltage: no meter online'
    : `Bus voltage: avg of ${b.n} ${b.n === 1 ? 'meter' : 'meters'}`;
}

export type BadgeLetter = 'H' | 'M' | 'L';
export interface MeterBadge {
  priority: AlarmPriority;
  letter: BadgeLetter;
  count: number;
}

const RANK: Record<string, number> = { low: 1, medium: 2, high: 3 };
const LETTER: Record<string, BadgeLetter> = { high: 'H', medium: 'M', low: 'L' };

/**
 * Per meter badge, counted per AD-B3: an alarm counts while it is active (acknowledged or not) or returned to
 * normal and still unacknowledged; shelved ones and `info` do not. The badge shows the highest priority.
 */
export function meterBadgesAd3(
  items: readonly AlarmDto[],
  now = Date.now(),
): Map<string, MeterBadge> {
  const out = new Map<string, MeterBadge>();
  const seen = new Set<string>();
  for (const a of items) {
    if (a.deviceId === null || seen.has(a.id)) continue;
    seen.add(a.id);
    const acked = a.acknowledgedAt !== null;
    const counts = a.state === 'active' || (a.state === 'cleared' && !acked);
    if (!counts) continue;
    const shelved = (a as { shelvedUntil?: string | null }).shelvedUntil;
    if (shelved && Date.parse(shelved) > now) continue;
    if ((a as { suppressed?: boolean }).suppressed) continue;
    const rank = RANK[a.priority];
    if (!rank) continue; // info
    const cur = out.get(a.deviceId);
    if (!cur) out.set(a.deviceId, { priority: a.priority, letter: LETTER[a.priority]!, count: 1 });
    else {
      cur.count += 1;
      if (rank > RANK[cur.priority]!) {
        cur.priority = a.priority;
        cur.letter = LETTER[a.priority]!;
      }
    }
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
