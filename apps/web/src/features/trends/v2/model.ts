import { ALARM_TREND_PAD_MS, resolvePeriod, siteParts } from '@qtech-ems/contracts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number) => String(n).padStart(2, '0');

/** The longest window the viewer accepts from a link or a custom pick. */
export const MAX_WINDOW_MS = 60 * DAY;
/** Series the batch endpoint answers at most (contracts `TREND_MAX_SERIES`); the builder plots six. */
export const BUILDER_MAX_SERIES = 6;

/* ---------- periods ---------- */

export type TrendPeriodId = 'last_24h' | 'last_7d' | 'last_30d' | 'today' | 'yesterday' | 'window';

/** Dropdown order and texts of the mockup (`PERIODS`). */
export const TREND_PERIODS: ReadonlyArray<readonly [Exclude<TrendPeriodId, 'window'>, string]> = [
  ['last_24h', 'Last 24 Hours'],
  ['last_7d', 'Last 7 Days'],
  ['last_30d', 'Last 30 Days'],
  ['today', 'Today'],
  ['yesterday', 'Yesterday'],
];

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
): TrendRange {
  if (id === 'window' && win) {
    return { id, from: win.from, to: win.to, live: false, shownTo: win.to };
  }
  const end = hourCeil(now);
  if (id === 'last_24h' || id === 'window') {
    return { id: 'last_24h', from: end - DAY, to: end, live: true, shownTo: now };
  }
  const p = resolvePeriod(id, now).current;
  const to = Math.min(p.to, end);
  return { id, from: p.from, to, live: id === 'today', shownTo: id === 'today' ? now : to };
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

/** Subtitle range line: `02 Dec 2026 15:00 – 03 Dec 2026 14:00 (Pakistan Time)`. */
export function rangeSubtitle(r: TrendRange): string {
  return `${fmtDateTime(r.from)} – ${fmtDateTime(r.shownTo)} (Pakistan Time)`;
}

/** X axis label of a point: time only inside a day or two, with the date for longer spans (mockup `timeCats`). */
export function axisLabel(t: number, r: Pick<TrendRange, 'id' | 'from' | 'to'>): string {
  const long = r.to - r.from > 48 * HOUR;
  if (long || r.id === 'last_24h') return `${fmtDateShort(t)} ${fmtTime(t)}`;
  return fmtTime(t);
}

/** `maxPoints` for the batch call: minute detail on short windows, hourly points beyond six hours. */
export const maxPointsFor = (from: number, to: number): number =>
  to - from <= 6 * HOUR ? 600 : 100;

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
