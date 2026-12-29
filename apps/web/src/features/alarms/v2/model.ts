import {
  resolvePeriod,
  siteParts,
  startOfSiteDay,
  type AlarmListQuery,
  type AlarmView,
  type PeriodCut,
  type PeriodPreset,
} from '@qtech-ems/contracts';
import { fmtNumber } from '@/shared/lib/format';
import type { AlarmAckResult, AlarmCountsDto, AlarmPriorityV2, AlarmV2Dto } from './contract';

/** The five pages of the Alarms tab (mockup `alarms.js`). `path` is the real route, `slug` the library id. */
export type AlarmsPageId = 'active' | 'unacked' | 'history' | 'priority' | 'events';

export interface AlarmsPageDef {
  id: AlarmsPageId;
  title: string;
  path: string;
  /** `GET /alarms?view=`; null for System Events (events feed plus communication alarms). */
  apiView: AlarmView | null;
  /** Base of the CSV file name. */
  csvId: string;
}

export const ALARMS_PAGES: readonly AlarmsPageDef[] = [
  {
    id: 'active',
    title: 'Active Alarms',
    path: '/alarms/active',
    apiView: 'active',
    csvId: 'active',
  },
  {
    id: 'unacked',
    title: 'Unacknowledged Alarms',
    path: '/alarms/unacked',
    apiView: 'unacked',
    csvId: 'unacknowledged',
  },
  {
    id: 'history',
    title: 'Alarm History',
    path: '/alarms/history',
    apiView: 'recent',
    csvId: 'history',
  },
  {
    id: 'priority',
    title: 'Alarms by Priority',
    path: '/alarms/priority',
    apiView: 'recent',
    csvId: 'by-priority',
  },
  {
    id: 'events',
    title: 'System Events',
    path: '/alarms/events',
    apiView: null,
    csvId: 'system-events',
  },
];

/** Page of a pathname. `/alarms/unacknowledged` (plan rev 3 path) is accepted as an alias of `unacked`. */
export function pageFromPath(pathname: string): AlarmsPageDef {
  const seg = /^\/alarms\/([^/?#]+)/.exec(pathname)?.[1] ?? 'active';
  const id: string = seg === 'unacknowledged' ? 'unacked' : seg;
  return ALARMS_PAGES.find((p) => p.id === id) ?? ALARMS_PAGES[0]!;
}

// ---------------------------------------------------------------------------------------------- labels

export const PRIORITY_LETTER: Record<AlarmPriorityV2, string> = {
  high: 'H',
  medium: 'M',
  low: 'L',
  info: 'I',
};
export const PRIORITY_LABEL: Record<AlarmPriorityV2, string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  info: 'Info',
};
/** Priorities offered as chips (the mockup's three; `info` alarms are reachable through the kind filter). */
export const CHIP_PRIORITIES: readonly AlarmPriorityV2[] = ['high', 'medium', 'low'];

/** Kind filter options, in the mockup's order; the v2 rule types follow. */
export const KIND_LABELS: Record<string, string> = {
  voltage_ln: 'Voltage (L-N)',
  frequency: 'Frequency',
  power_factor: 'Power factor',
  demand_mdi: 'Demand / MDI',
  comm_loss: 'Communication loss',
  threshold: 'Threshold',
  rate_of_change: 'Rate of change',
  stale: 'Stale data',
  data_health: 'Data health',
  counter_reset: 'Counter reset',
  pf_min: 'Power factor',
  derived_threshold: 'Derived value',
  system: 'System',
};
export const KIND_FILTER_KEYS = [
  'voltage_ln',
  'frequency',
  'power_factor',
  'demand_mdi',
  'comm_loss',
  'threshold',
  'rate_of_change',
  'stale',
  'data_health',
  'counter_reset',
  'derived_threshold',
] as const;

export const CATEGORY_LABELS: Record<string, string> = {
  power_quality: 'Power quality',
  energy: 'Energy',
  asset: 'Asset',
  diagnostics: 'Diagnostics',
  system_health: 'System health',
  general: 'General',
};

export const kindLabel = (a: Pick<AlarmV2Dto, 'ruleType' | 'kind'>): string =>
  KIND_LABELS[a.ruleType] ?? KIND_LABELS[a.kind] ?? a.ruleType ?? a.kind;

/** Trend page of the kind (mockup `TREND`). */
export function trendIdFor(a: Pick<AlarmV2Dto, 'ruleType' | 'kind' | 'tagKey'>): string {
  switch (a.ruleType || a.kind) {
    case 'voltage_ln':
      return 'site-voltage';
    case 'power_factor':
    case 'pf_min':
      return 'pf-reactive';
    case 'demand_mdi':
      return 'demand-mdi';
    case 'threshold':
      return a.tagKey?.startsWith('v_') ? 'site-voltage' : 'site-load';
    case 'derived_threshold':
      return 'site-voltage';
    default:
      return 'site-load';
  }
}

const HALF_HOUR = 30 * 60_000;
const HOUR = 3_600_000;

/**
 * Link to the alarm trend window (shot 22). `start` is the pick-up and `end` the clear time (or now while it
 * is active), both epoch ms: T1 reads these. `from` and `to` are the padded window the mockup links with
 * (drawer: -30 min / +30 min; table button: pick-up +/- 1 h). `mark` is the setpoint for the limit line.
 */
export function trendWindowHref(
  a: Pick<AlarmV2Dto, 'ruleType' | 'kind' | 'tagKey' | 'startedAt' | 'clearedAt' | 'threshold'>,
  half: 'drawer' | 'row' = 'drawer',
  now = Date.now(),
): string {
  const pad = half === 'drawer' ? HALF_HOUR : HOUR;
  const start = Date.parse(a.startedAt);
  const end = a.clearedAt ? Date.parse(a.clearedAt) : now;
  const q = new URLSearchParams({
    start: String(Math.round(start)),
    end: String(Math.round(end)),
    from: String(Math.round(start - pad)),
    to: String(Math.round(half === 'drawer' ? end + pad : start + pad)),
  });
  if (a.threshold !== null && Number.isFinite(a.threshold))
    q.set('mark', String(+a.threshold.toFixed(6)));
  return `/trends/${trendIdFor(a)}?${q.toString()}`;
}

// ------------------------------------------------------------------------------------------ cell text

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number) => String(n).padStart(2, '0');

/** "03 Dec 2026 13:36" in site time (mockup `F.dateTime`). */
export function fmtDateTime(ms: number): string {
  const p = siteParts(ms);
  const min = Math.floor((((ms % 3_600_000) + 3_600_000) % 3_600_000) / 60_000);
  return `${p2(p.d)} ${MON[p.m]} ${p.y} ${p2(p.h)}:${p2(min)}`;
}
export const fmtIsoDateTime = (iso: string | null): string =>
  iso && Number.isFinite(Date.parse(iso)) ? fmtDateTime(Date.parse(iso)) : '-';

/** "ongoing 7.7 h" / "45 s" / "12 min" (mockup `dur`). */
export function fmtDuration(
  a: Pick<AlarmV2Dto, 'state' | 'startedAt' | 'clearedAt' | 'durationS'>,
  now: number,
): string {
  const active = a.state === 'active';
  let s: number | null | undefined;
  if (active) s = Math.round((now - Date.parse(a.startedAt)) / 1000);
  else if (a.durationS !== undefined && a.durationS !== null) s = a.durationS;
  else if (a.clearedAt) s = Math.round((Date.parse(a.clearedAt) - Date.parse(a.startedAt)) / 1000);
  if (s === null || s === undefined || !Number.isFinite(s)) return '-';
  const pre = active ? 'ongoing ' : '';
  if (s < 60) return `${pre}${+s.toFixed(1)} s`;
  if (s < 3600) return `${pre}${Math.round(s / 60)} min`;
  return `${pre}${(s / 3600).toFixed(1)} h`;
}

/**
 * "4 occurrences". `occurrences` is the total for this rule on this meter (the API's per-key count, which also
 * counts re-arm pick-ups), not the pick-ups of one alarm, so it is shown as a count (X3Q-P3-05).
 */
export function fmtOccurrences(n: number): string {
  const k = Math.max(1, Math.round(n));
  return `${k} occurrence${k === 1 ? '' : 's'}`;
}

const dpFor = (unit: string) => (unit === 'Hz' ? 2 : unit === 'kW' ? 0 : unit === 'V' ? 1 : 2);

/** Smallest extra precision (up to +4 dp) at which `v` and `limit` print differently; `base` when they are equal. */
function dpApart(v: number, limit: number, base: number): number {
  if (v === limit) return base;
  for (let dp = base; dp < base + 4; dp++) {
    if (fmtNumber(v, dp) !== fmtNumber(limit, dp)) return dp;
  }
  return base + 4;
}

/** "216.2 V vs 218.5 V" (mockup `valLimit`); "-" when there is no reading. */
export function fmtValueVsLimit(
  a: Pick<AlarmV2Dto, 'extremeValue' | 'peakValue' | 'lastValue' | 'threshold' | 'unit'>,
): string {
  const v = a.extremeValue ?? a.peakValue ?? a.lastValue;
  if (v === null || v === undefined) return '-';
  const u = a.unit ? ` ${a.unit}` : '';
  // a value that is not the limit never prints equal to it ("0.90 vs 0.90" for a power factor of 0.896)
  const dp = a.threshold === null ? dpFor(a.unit) : dpApart(v, a.threshold, dpFor(a.unit));
  const lim = a.threshold === null ? '-' : `${fmtNumber(a.threshold, dp)}${u}`;
  return `${fmtNumber(v, dp)}${u} vs ${lim}`;
}

/** Message: the API's `detail.message` when it sends one, else built from the rule and direction. */
export const RAISED_TEXT = 'Warning ended: the value passed the alarm limit, see the (alarm) entry';
export const RAISED_SHORT = 'Ended: see the (alarm) entry';
/** The engine's note on the dropout of a warning that became an alarm (`LEVEL_RAISED_NOTE`). */
export const RAISED_NOTE = 'raised to alarm level';

/** A cleared warning whose value did not recover: it passed the alarm limit. */
export const raisedToAlarm = (a: { state: string; detail?: Record<string, unknown> | null }) =>
  a.state !== 'active' && a.detail?.['clearReason'] === 'raised_to_alarm';

export const REPLACED_SHORT = 'Meter replaced';
export const REPLACED_TEXT = 'Meter replaced: the alarm ended with the old meter';

/** F-11: an alarm that ended because its meter was replaced, not because the value recovered. */
export const meterReplaced = (a: { state: string; detail?: Record<string, unknown> | null }) =>
  a.state !== 'active' && a.detail?.['clearReason'] === 'meter_replaced';

export function alarmMessage(a: AlarmV2Dto): string {
  const m = a.detail?.['message'];
  if (typeof m === 'string' && m) return m;
  // N-12: the rule text of a two-level limit ends in its level; say it after the message
  const level = / \((?:warning|alarm)\)$/.exec(a.ruleName ?? '')?.[0];
  if (level)
    return `${alarmMessage({ ...a, ruleName: a.ruleName.slice(0, -level.length) })}${level}`;
  const low = a.direction === 'low';
  const phase = typeof a.detail?.['phase'] === 'string' ? ` (phase ${a.detail['phase']})` : '';
  switch (a.ruleType || a.kind) {
    case 'comm_loss':
      return 'No response from meter (timeout)';
    case 'voltage_ln':
      return `Voltage L-N ${low ? 'low' : 'high'}${phase}`;
    case 'frequency':
      return `Frequency ${low ? 'low' : 'high'}`;
    case 'power_factor':
    case 'pf_min':
      return a.threshold !== null
        ? `Power factor below ${fmtNumber(a.threshold, 2)}`
        : 'Power factor low';
    case 'demand_mdi':
      return 'Demand above limit';
    case 'system':
      // a built-in check has no high or low: its rule text says it all
      return a.ruleName || kindLabel(a);
    default:
      return `${a.ruleName || kindLabel(a)} ${low ? 'low' : 'high'}`;
  }
}

/** Area = the hierarchy node above the meter (mockup `areaOf`); "-" when the meter is not placed. */
export function areaOf(a: Pick<AlarmV2Dto, 'nodePath' | 'deviceName'>): string {
  if (!a.nodePath) return '-';
  const parts = a.nodePath.split(' / ').map((s) => s.trim());
  if (a.deviceName && parts[parts.length - 1] === a.deviceName) parts.pop();
  return parts.length > 0 ? parts[parts.length - 1]! : '-';
}

/** Why Acknowledge is disabled for a role without `alarms.ack` (same wording as the v1 screen). */
export const NO_ACK_REASON = 'Operators can acknowledge alarms';
/** Id of the visible line that states `NO_ACK_REASON`; the disabled Acknowledge controls point at it. */
export const NO_ACK_REASON_ID = 'alarms-ack-reason';

export const isAcked = (a: Pick<AlarmV2Dto, 'acknowledgedAt'>) => a.acknowledgedAt !== null;

export const NO_SHELVE_REASON = 'Operators can shelve alarms';
/** Id of the visible line that states `NO_SHELVE_REASON`; the disabled Shelve controls point at it. */
export const NO_SHELVE_REASON_ID = 'alarms-shelve-reason';

/** Durations the Shelve dialog offers (the API accepts 5 to 1440 minutes). */
export const SHELVE_CHOICES = [
  { minutes: 15, label: '15 minutes' },
  { minutes: 30, label: '30 minutes' },
  { minutes: 60, label: '1 hour' },
  { minutes: 240, label: '4 hours' },
  { minutes: 480, label: '8 hours' },
  { minutes: 1440, label: '24 hours' },
] as const;
export const fmtShelveMinutes = (m: number): string =>
  SHELVE_CHOICES.find((c) => c.minutes === m)?.label ?? `${m} minutes`;
export const DEFAULT_SHELVE_MINUTES = 30;
export const SHELVE_NOTE_MAX = 500;

/** Shelved now: the shelf end is still ahead (a past one no longer silences). */
export function isShelved(a: Pick<AlarmV2Dto, 'shelvedUntil'>, now: number): boolean {
  return a.shelvedUntil !== null && Date.parse(a.shelvedUntil) > now;
}

/** An alarm that cleared and was acknowledged is over: the API refuses to shelve it. */
export const canShelveAlarm = (a: Pick<AlarmV2Dto, 'state' | 'acknowledgedAt'>): boolean =>
  a.state === 'active' || a.acknowledgedAt === null;

/** "30 min left", "2 h 5 min left", "1 d left"; "less than 1 min left" in the last minute. */
export function fmtShelfLeft(shelvedUntil: string, now: number): string {
  const mins = Math.ceil((Date.parse(shelvedUntil) - now) / 60_000);
  if (!(mins > 0)) return 'less than 1 min left';
  if (mins < 60) return `${mins} min left`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h >= 24) return `${Math.floor(h / 24)} d${h % 24 ? ` ${h % 24} h` : ''} left`;
  return `${h} h${m ? ` ${m} min` : ''} left`;
}

// ------------------------------------------------------------------------------------------- periods

export type HistoryPeriodId =
  'last_24h' | 'last_7d' | 'this_week' | 'last_30d' | 'this_month' | 'all';
export const HISTORY_PERIODS: readonly { id: HistoryPeriodId; label: string }[] = [
  { id: 'last_24h', label: 'Last 24 hours' },
  { id: 'last_7d', label: 'Last 7 days' },
  { id: 'this_week', label: 'This week' },
  { id: 'last_30d', label: 'Last 30 days' },
  { id: 'this_month', label: 'This month' },
  { id: 'all', label: 'All available' },
];
const DAY = 86_400_000;

/**
 * `from` sent for "All available". The API gives the `recent` view a 24 h window when `from` is missing
 * (by design), so "all" must say where it starts: the epoch is before any alarm.
 */
export const ALL_AVAILABLE_FROM = '1970-01-01T00:00:00.000Z';

/**
 * Start of a history period in epoch ms (null = all). The rolling ones count back from `now` like the
 * mockup; the calendar ones use `periods.ts` (weeks start Monday, site time).
 */
export function historyFrom(id: HistoryPeriodId, now: number, cut?: PeriodCut): number | null {
  switch (id) {
    case 'last_24h':
      return now - DAY;
    case 'last_7d':
      return now - 7 * DAY;
    case 'last_30d':
      return now - 30 * DAY;
    case 'this_week':
    case 'this_month':
      // this week and this month are cut on the production day of the site (F-1b)
      return resolvePeriod(id satisfies PeriodPreset, now, 'none', cut).current.from;
    case 'all':
      return null;
  }
}

// ---------------------------------------------------------------------------------------- list query

export interface ToolbarState {
  priority: readonly AlarmPriorityV2[];
  kind: string;
  category: string;
  q: string;
  period: HistoryPeriodId;
  pageSize: 10 | 25 | 50 | 100;
  deviceIds: readonly string[];
  /** Show only the shelved alarms (the "Shelved (N)" chip); absent or false = the page's own list. */
  shelvedOnly?: boolean;
}
/** Device filter for a source selection that has no meters: matches nothing. */
export const NO_DEVICE = '__none__';

export const DEFAULT_TOOLBAR: ToolbarState = {
  priority: [],
  kind: '',
  category: '',
  q: '',
  period: 'last_30d',
  pageSize: 100,
  deviceIds: [],
};

/** `GET /alarms` query of a page and its toolbar. `now` only matters for the history periods. */
export function buildListQuery(
  page: AlarmsPageDef,
  t: ToolbarState,
  now: number,
  cursor?: string,
  cut?: PeriodCut,
): Partial<Record<keyof AlarmListQuery, string | number>> {
  const q: Partial<Record<keyof AlarmListQuery, string | number>> = {
    view: page.apiView ?? 'recent',
    // By Priority charts the whole window: fixed 100 per page, the page walks the cursors.
    limit: page.id === 'priority' ? 100 : t.pageSize,
  };
  if (t.priority.length) q.priority = t.priority.join(',');
  if (t.kind) q.kind = t.kind;
  if (t.category) q.category = t.category;
  if (t.q.trim()) q.q = t.q.trim();
  if (t.deviceIds.length) q.deviceId = t.deviceIds.join(',');
  if (t.shelvedOnly) q.shelved = 'only';
  if (page.id === 'history') {
    const from = historyFrom(t.period, now, cut);
    q.from = from === null ? ALL_AVAILABLE_FROM : new Date(from).toISOString();
  }
  if (page.id === 'priority') q.from = new Date(now - 30 * DAY).toISOString();
  if (cursor) q.cursor = cursor;
  return q;
}

// ------------------------------------------------------------------------------------------- counts

/** Priority tiles of the Active page's summary line ("same as top-bar counters"). */
export function headerCounts(c: AlarmCountsDto | null): { H: number; M: number; L: number } {
  return { H: c?.high ?? 0, M: c?.medium ?? 0, L: c?.low ?? 0 };
}

/** Group alarms by priority, most severe first (By Priority page). Empty groups are dropped. */
export function groupByPriority(items: readonly AlarmV2Dto[]) {
  return (['high', 'medium', 'low', 'info'] as const)
    .map((p) => ({ priority: p, items: items.filter((a) => a.priority === p) }))
    .filter((g) => g.items.length > 0);
}

/** Alarms per site day over the last `days` days, per priority (stacked chart of the By Priority page). */
export function dailyCounts(items: readonly AlarmV2Dto[], now: number, days = 30) {
  const d0 = startOfSiteDay(now);
  const cats: string[] = [];
  const series: Record<'high' | 'medium' | 'low', number[]> = { high: [], medium: [], low: [] };
  for (let i = days - 1; i >= 0; i--) {
    const t0 = d0 - i * DAY;
    const p = siteParts(t0);
    cats.push(`${p2(p.d)} ${MON[p.m]}`);
    for (const k of ['high', 'medium', 'low'] as const)
      series[k].push(
        items.filter((a) => {
          const t = Date.parse(a.startedAt);
          return a.priority === k && t >= t0 && t < t0 + DAY;
        }).length,
      );
  }
  return { categories: cats, series };
}

// ----------------------------------------------------------------------------------------------- ack

/** Message for the first failed result of an acknowledge call; null when everything went through. */
export function ackProblem(results: readonly AlarmAckResult[]): string | null {
  const conflicts = results.filter((r) => r.outcome === 'conflict').length;
  if (conflicts > 0)
    return conflicts === 1
      ? 'Someone else changed this alarm. It has been refreshed: check it and acknowledge again.'
      : `${conflicts} alarms were changed by someone else. They have been refreshed: check them and acknowledge again.`;
  const missing = results.filter((r) => r.outcome === 'not_found').length;
  if (missing > 0) return `${missing} alarm${missing === 1 ? ' was' : 's were'} not found.`;
  return null;
}

// ------------------------------------------------------------------------------------------------ CSV

export const CSV_HEAD = [
  'ID',
  'Priority',
  'State',
  'Acknowledged',
  'Time (Pakistan Time)',
  'Meter',
  'Area',
  'Kind',
  'Message',
  'Value vs limit',
  'Duration',
];

export function csvRows(list: readonly AlarmV2Dto[], now: number): string[][] {
  return list.map((a) => [
    a.id,
    PRIORITY_LETTER[a.priority],
    a.state === 'active' ? 'Active' : 'Cleared',
    isAcked(a) ? 'Yes' : 'No',
    fmtIsoDateTime(a.startedAt),
    a.deviceName ?? 'System',
    areaOf(a),
    kindLabel(a),
    alarmMessage(a),
    fmtValueVsLimit(a),
    fmtDuration(a, now),
  ]);
}

/**
 * Refetch interval of a list. By Priority holds up to 10 pages and a poll re-reads all of them, so while the
 * live stream is up it does not poll at all (alarm frames invalidate the list), even before the first frame
 * arrives. This differs on purpose from the shared rule (`useAlarmListPoll` in shared/api/queries.ts keeps
 * polling until an alarm frame has arrived, so a stream that is up but silent cannot freeze a list): the
 * By Priority page keeps its own safety net, because its query key carries the minute-rolled `from`, so the
 * list is re-read once a minute even when the stream is silent. The other pages follow `poll`.
 */
export function listRefetchInterval(
  pageId: string,
  sseUp: boolean,
  poll: number | false,
): number | false {
  return pageId === 'priority' && sseUp ? false : poll;
}

/** The alarm as a message names it, so that it is clear which one it is about. */
export const alarmOnDevice = (a: AlarmV2Dto): string =>
  `${alarmMessage(a)} on ${a.deviceName ?? 'System'}`;

/**
 * A failure that is said away from the alarm's own window. "Could not" is for a refusal only: with a lost answer the
 * write may have been done.
 */
export const failedText = (
  verb: 'acknowledge' | 'shelve' | 'unshelve',
  what: string,
  message: string,
  lost?: string | null,
): string =>
  lost
    ? `${verb[0]!.toUpperCase()}${verb.slice(1)} ${what}: ${lost}`
    : `Could not ${verb} ${what}. ${message}`;
