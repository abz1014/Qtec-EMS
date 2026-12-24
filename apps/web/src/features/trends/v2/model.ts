import {
  ALARM_TREND_PAD_MS,
  resolvePeriod,
  addLabelDays,
  productionDayByLabel,
  siteMidnight,
  siteParts,
  type PeriodCut,
} from '@qtech-ems/contracts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number) => String(n).padStart(2, '0');

/** The longest window the viewer accepts from a link or a custom pick. */
export const MAX_WINDOW_MS = 60 * DAY;
/** Series the batch endpoint answers at most (contracts `TREND_MAX_SERIES`); the builder plots six. */
export const BUILDER_MAX_SERIES = 6;

/* ---------- periods ---------- */

export type TrendPeriodId =
  'last_24h' | 'last_7d' | 'last_30d' | 'today' | 'yesterday' | 'this_month' | 'window';

/** Dropdown order and texts of the mockup (`PERIODS`). */
export const TREND_PERIODS: ReadonlyArray<readonly [Exclude<TrendPeriodId, 'window'>, string]> = [
  ['last_24h', 'Last 24 Hours'],
  ['last_7d', 'Last 7 Days'],
  ['last_30d', 'Last 30 Days'],
  ['today', 'Today'],
  ['yesterday', 'Yesterday'],
];

/** The period options with the plain "Today" naming the day start of the site ("Today (since 06:00)"). */
export function withTodayText<T extends readonly [string, string]>(
  options: readonly T[],
  todayText: string,
): Array<readonly [string, string]> {
  return options.map((o) => (o[0] === 'today' ? ([o[0], todayText] as const) : o));
}

export interface TrendRange {
  id: TrendPeriodId;
  /** Epoch ms, inclusive. */
  from: number;
  /** Epoch ms, exclusive: the axis end (the next full hour for periods that run now). */
  to: number;
  /** The range follows the live meter reading (last point refreshed every 5 s). */
  live: boolean;
  /** Last instant shown in the subtitle (now for running periods, else `to`). */
  shownTo: number;
}

/** Start of the next full site hour: the axis end of a period that includes "now" (site hours are UTC hours). */
export const hourCeil = (ms: number): number => Math.floor(ms / HOUR) * HOUR + HOUR;

/**
 * Range of a period at `now`. Day, week and month boundaries come from the contracts (Monday weeks, PKT);
 * a period never reaches past the next full hour. `win` is the alarm window from the link.
 */
export function trendRange(
  id: TrendPeriodId,
  now: number,
  win?: { from: number; to: number } | null,
  cut?: PeriodCut,
): TrendRange {
  if (id === 'window' && win) {
    return { id, from: win.from, to: win.to, live: false, shownTo: win.to };
  }
  const end = hourCeil(now);
  if (id === 'last_24h' || id === 'window') {
    return { id: 'last_24h', from: end - DAY, to: end, live: true, shownTo: now };
  }
  // today, yesterday and this month are cut on the production day of the site (F-1b)
  const p = resolvePeriod(id, now, 'none', cut).current;
  const to = Math.min(p.to, end);
  const live = id === 'today' || id === 'this_month';
  return { id, from: p.from, to, live, shownTo: live ? now : to };
}

/** `03 Dec 2026 12:36` in site time. */
export function fmtDateTime(ms: number): string {
  const p = siteParts(ms);
  const min = Math.floor((((ms % HOUR) + HOUR) % HOUR) / 60_000);
  return `${p2(p.d)} ${MONTHS[p.m]} ${p.y} ${p2(p.h)}:${p2(min)}`;
}
export const fmtDateShort = (ms: number) => {
  const p = siteParts(ms);
  return `${p2(p.d)} ${MONTHS[p.m]}`;
};
export const fmtTime = (ms: number) => {
  const p = siteParts(ms);
  const min = Math.floor((((ms % HOUR) + HOUR) % HOUR) / 60_000);
  return `${p2(p.h)}:${p2(min)}`;
};

/** Subtitle range line: `02 Dec 2026 22:00 – 03 Dec 2026 21:16 (Pakistan Time)` (last 24 hours at the frozen demo clock). */
export function rangeSubtitle(r: TrendRange): string {
  return `${fmtDateTime(r.from)} – ${fmtDateTime(r.shownTo)} (Pakistan Time)`;
}

/** X axis label of a point: time only inside a day or two, with the date for longer spans (mockup `timeCats`). */
export function axisLabel(t: number, r: Pick<TrendRange, 'id' | 'from' | 'to'>): string {
  const long = r.to - r.from > 48 * HOUR;
  if (long || r.id === 'last_24h') return `${fmtDateShort(t)} ${fmtTime(t)}`;
  return fmtTime(t);
}

/**
 * `maxPoints` for the batch call. The API picks the finest resolution that fits: minute detail up to 6 hours (600
 * points), then hourly points up to 8 days (so 24 h gives 24 and 7 d gives 168 hourly points, not daily ones), and
 * daily points beyond that (30 days and a month would be 720 hourly points).
 */
export const maxPointsFor = (from: number, to: number): number => {
  const span = to - from;
  return span <= 6 * HOUR ? 600 : span <= 8 * DAY ? 200 : 100;
};

/* ---------- alarm link: /trends/<id>?from=<ms>&to=<ms>&mark=<setpoint> ---------- */

export interface AlarmLink {
  /** Window to show; null when `from`/`to` are absent or unusable. */
  window: { from: number; to: number } | null;
  /** Setpoint to draw as a line; null when absent or unusable. */
  mark: number | null;
  /** Shaded alarm band (pickup to clear); null without start/end and without a window longer than 2 x padding. */
  band: { from: number; to: number } | null;
}

const EPOCH_MS = /^\d{1,15}$/;
/** Largest setpoint magnitude accepted from a link. */
const MARK_MAX = 1e9;

/**
 * Reads `from`, `to` (epoch ms) and `mark` (setpoint) from a query string. Every value is validated on its
 * own: junk, a reversed or empty window, or a window over 60 days drops that part only, never throws.
 * The band is the window without its +/- 30 min padding (the alarm itself), or `start`/`end` when the link
 * names them; a window of 2 x padding or less has no band.
 */
export function parseAlarmLink(search: string | URLSearchParams): AlarmLink {
  const q = typeof search === 'string' ? new URLSearchParams(search) : search;
  const ms = (k: string): number | null => {
    const v = q.get(k);
    if (v === null || !EPOCH_MS.test(v)) return null;
    const n = Number(v);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  };
  const from = ms('from');
  const to = ms('to');
  const window =
    from !== null && to !== null && to > from && to - from <= MAX_WINDOW_MS ? { from, to } : null;
  const m = q.get('mark');
  const markNum = m !== null && m.trim() !== '' ? Number(m) : NaN;
  const markN = Number.isFinite(markNum) && Math.abs(markNum) <= MARK_MAX ? markNum : null;
  let band: AlarmLink['band'] = null;
  if (window) {
    const s = ms('start');
    const e = ms('end');
    if (s !== null && e !== null && e > s && s >= window.from && e <= window.to)
      band = { from: s, to: e };
    else if (window.to - window.from > 2 * ALARM_TREND_PAD_MS)
      band = { from: window.from + ALARM_TREND_PAD_MS, to: window.to - ALARM_TREND_PAD_MS };
  }
  return { window, mark: markN, band };
}

/* ---------- legacy v1 links: /trends/power and /trends/energy keep their query through the redirect ---------- */

/** v1 `qty` value -> v2 quantity key (`QTY` below). */
export const LEGACY_QTY: Readonly<Record<string, string>> = {
  kw: 'kw',
  v: 'vln',
  a: 'i',
  hz: 'hz',
  pf: 'pf',
};

/** v1 `preset` value -> v2 period. `month` is the live "This month" period, so a saved copy keeps following the month. */
export const LEGACY_PRESET: Readonly<Record<string, Exclude<TrendPeriodId, 'window'>>> = {
  today: 'today',
  yesterday: 'yesterday',
  '7d': 'last_7d',
  '30d': 'last_30d',
  month: 'this_month',
};

/** What a legacy link asks for. Every field is validated on its own; junk is ignored, never thrown. */
export interface LegacyQuery {
  /** Device ids from `meters`, de-duplicated, in link order; empty when absent. */
  meters: string[];
  /** Builder quantity key, or null when `qty` is absent or unknown. */
  qty: string | null;
  /** Period to open on, or null for the page default. */
  period: TrendPeriodId | null;
  /** Window for `period: 'window'`. */
  window: { from: number; to: number } | null;
  /** Notes about parts of the link that were not applied (shown on the page). */
  notes: string[];
}

const parseInstant = (v: string | null): number | null => {
  if (!v) return null;
  const n = /^\d{10,}$/.test(v) ? Number(v) : Date.parse(v);
  return Number.isFinite(n) ? n : null;
};
/** `YYYY-MM-DD` (a v1 date input) as site midnight; null for junk and for dates that do not exist (2026-02-31). */
const dateInput = (v: string | null): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v ?? '');
  if (!m) return null;
  const ms = siteMidnight(+m[1]!, +m[2]! - 1, +m[3]!);
  const p = siteParts(ms);
  return p.y === +m[1]! && p.m === +m[2]! - 1 && p.d === +m[3]! ? ms : null;
};
const okWindow = (from: number, to: number) => to > from && to - from <= MAX_WINDOW_MS;

/**
 * Reads the query of an old link. `power` is `/trends/power` (`meters`, `qty`, and `at` (+/- 1 h) or ISO `from`
 * and `to`); `energy` is `/trends/energy` (`meters`, `metric`, `preset`, and date-input `from`/`to` for
 * `preset=custom`). A custom date range becomes the v2 `'window'` period; `preset=month` is the live `this_month` period.
 */
export function parseLegacyQuery(
  kind: 'power' | 'energy',
  search: string | URLSearchParams,
  _now: number, // kept for callers: no v1 parameter is relative to now any more (month is the live period)
  cut?: PeriodCut,
): LegacyQuery {
  const q = typeof search === 'string' ? new URLSearchParams(search) : search;
  const out: LegacyQuery = { meters: [], qty: null, period: null, window: null, notes: [] };
  const m = q.get('meters');
  if (m)
    out.meters = [
      ...new Set(
        m
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean),
      ),
    ];
  const win = (from: number, to: number, what: string) => {
    if (okWindow(from, to)) {
      out.period = 'window';
      out.window = { from, to };
    } else out.notes.push(`The ${what} in the link is not usable, so the default period is shown.`);
  };
  if (kind === 'power') {
    const qty = q.get('qty');
    if (qty !== null && Object.hasOwn(LEGACY_QTY, qty)) out.qty = LEGACY_QTY[qty]!;
    let at: number | null = null;
    if (q.has('at')) {
      at = parseInstant(q.get('at'));
      if (at === null)
        out.notes.push('The time in the link is not usable, so the default period is shown.');
    }
    if (at !== null) win(at - 3_600_000, at + 3_600_000, 'time');
    else if (q.has('from') || q.has('to')) {
      const from = parseInstant(q.get('from'));
      const to = parseInstant(q.get('to'));
      if (from !== null && to !== null) win(from, to, 'time window');
      else
        out.notes.push(
          'The time window in the link is not usable, so the default period is shown.',
        );
    }
    return out;
  }
  const metric = q.get('metric');
  if (metric && metric !== 'e_act_del')
    out.notes.push(
      'Only active energy (e_act_del) is shown here, so the metric in the link is ignored.',
    );
  const preset = q.get('preset');
  if (preset !== null && Object.hasOwn(LEGACY_PRESET, preset)) out.period = LEGACY_PRESET[preset]!;
  else if (preset === 'custom') {
    const a = dateInput(q.get('from'));
    const b = dateInput(q.get('to'));
    // custom dates run from day start to day start (owner answer C3)
    const start = (date: string, add: number) =>
      productionDayByLabel(cut!.rules, cut!.timeZone, addLabelDays(date, add)).start;
    if (a !== null && b !== null) {
      if (cut) win(start(q.get('from')!, 0), start(q.get('to')!, 1), 'date range');
      else win(a, b + DAY, 'date range');
    }
    else out.notes.push('The dates in the link are not usable, so the default period is shown.');
  }
  return out;
}

/* ---------- series helpers ---------- */

export interface Pt {
  /** Epoch ms. */
  t: number;
  v: number | null;
}

/** Index of the last point that has a value, or -1. */
export function lastIdx(a: ReadonlyArray<number | null>): number {
  for (let i = a.length - 1; i >= 0; i--) if (a[i] !== null && a[i] !== undefined) return i;
  return -1;
}

/** Index range of `times` that covers [from, to] (nearest point at or before `from`, at or after `to`). */
export function indexSpan(
  times: readonly number[],
  from: number,
  to: number,
): [number, number] | null {
  if (times.length === 0) return null;
  let i0 = 0;
  let i1 = times.length - 1;
  times.forEach((t, k) => {
    if (t <= from) i0 = k;
  });
  for (let k = times.length - 1; k >= 0; k--) {
    if (times[k]! >= to) i1 = k;
    else break;
  }
  return i0 <= i1 ? [i0, i1] : null;
}

/** HTML-escape text that goes into a chart tooltip or legend (meter names are user text). */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** `en-PK`-style number text: grouping with commas, fixed decimals, "-" for a missing value. */
export function fmtNum(v: number | null | undefined, dp = 0): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '-';
  return v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}

/** Series colours of the builder and Energy by Meter (mockup `PAL12`). */
export const PAL12 = [
  '#2E9E48',
  '#3E78C2',
  '#E6A423',
  '#8A63C9',
  '#1F9E9A',
  '#DA5A5A',
  '#6B7788',
  '#9BB83A',
  '#C2569B',
  '#4FA3D9',
  '#B5772E',
  '#7A9E7E',
];

/* ---------- quantities of the builder ---------- */

export interface Qty {
  label: string;
  tag: string;
  unit: string;
  dp: number;
  /** Follows the live reading (kWh comes from the energy counters, so it does not). */
  live: boolean;
}
/** Quantities of the builder (mockup `QTY`). kWh is read from the energy counters per hour (or per day on long ranges). */
export const QTY: Record<string, Qty> = {
  kw: { label: 'kW', tag: 'p_total', unit: 'kW', dp: 0, live: true },
  vln: { label: 'V L-N avg', tag: 'v_ln_avg', unit: 'V', dp: 1, live: true },
  i: { label: 'I avg', tag: 'i_avg', unit: 'A', dp: 0, live: true },
  pf: { label: 'PF', tag: 'pf_total', unit: '', dp: 2, live: true },
  hz: { label: 'Hz', tag: 'freq', unit: 'Hz', dp: 2, live: true },
  kwh: { label: 'kWh', tag: 'e_act_del', unit: 'kWh', dp: 0, live: false },
};
/** Builder quantity key of a tag key, or null for a tag the builder does not offer. */
export const qtyOfTag = (tag: string): string | null =>
  Object.keys(QTY).find((k) => QTY[k]!.tag === tag) ?? null;
