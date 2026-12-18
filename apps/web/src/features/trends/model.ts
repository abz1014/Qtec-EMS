import { resolvePeriod, type PeriodCut } from '@qtech-ems/contracts';
import type { Trend, TrendPoint } from '@/shared/api/types';
import { startOfSiteDay, toSiteIso } from '@/features/energy/model';
import type { QuantityKey } from './link';

export type { QuantityKey };

/* Site time is Asia/Karachi: UTC+5 all year, no DST, so fixed-offset arithmetic is exact. */
const SITE_OFFSET_MS = 5 * 3_600_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** At most this many series are overlaid; the chart palette has this many distinguishable colours. */
export const MAX_SERIES = 6;
/** A group (area) source summed over its meters reads this many meters at most. */
export const MAX_GROUP_METERS = 12;
/** Longest custom range (days): beyond it the 1 h resolution runs out. */
export const MAX_CUSTOM_DAYS = 60;

/* ---------- quantities ---------- */

export interface Quantity {
  key: QuantityKey;
  label: string;
  /** Canonical tag key every template maps this quantity to. */
  tag: string;
  unit: string;
  digits: number;
  /** A group of meters can be added up (kW only). */
  additive: boolean;
  /** Keep the y baseline at zero. */
  includeZero: boolean;
  yMax?: number;
}

export const QUANTITIES: Quantity[] = [
  {
    key: 'kw',
    label: 'Power',
    tag: 'p_total',
    unit: 'kW',
    digits: 1,
    additive: true,
    includeZero: true,
  },
  {
    key: 'v',
    label: 'Voltage',
    tag: 'v_ln_avg',
    unit: 'V',
    digits: 1,
    additive: false,
    includeZero: false,
  },
  {
    key: 'a',
    label: 'Current',
    tag: 'i_avg',
    unit: 'A',
    digits: 1,
    additive: false,
    includeZero: true,
  },
  {
    key: 'hz',
    label: 'Frequency',
    tag: 'freq',
    unit: 'Hz',
    digits: 2,
    additive: false,
    includeZero: false,
  },
  {
    key: 'pf',
    label: 'Power factor',
    tag: 'pf_total',
    unit: '',
    digits: 3,
    additive: false,
    includeZero: false,
    yMax: 1,
  },
];

export const quantityInfo = (k: QuantityKey): Quantity => QUANTITIES.find((q) => q.key === k)!;

export function parseQuantity(v: string | null): QuantityKey {
  return QUANTITIES.some((q) => q.key === v) ? (v as QuantityKey) : 'kw';
}

/* ---------- windows ---------- */

export type WindowKey = '1h' | '6h' | '24h' | 'today' | 'yesterday' | '7d' | '30d' | 'custom';

export const WINDOWS: { key: WindowKey; label: string }[] = [
  { key: '1h', label: '1 h' },
  { key: '6h', label: '6 h' },
  { key: '24h', label: '24 h' },
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: '7d', label: '7 d' },
  { key: '30d', label: '30 d' },
  { key: 'custom', label: 'Custom' },
];

const ROLLING: Partial<Record<WindowKey, number>> = {
  '1h': HOUR,
  '6h': 6 * HOUR,
  '24h': DAY,
  '7d': 7 * DAY,
  '30d': 30 * DAY,
};

/** Windows that end at "now" and so slide forward as time passes. */
export const isLive = (k: WindowKey) => k in ROLLING || k === 'today';

export interface TimeRange {
  from: number;
  to: number;
}

/** Range of a preset window at `now` (epoch ms). `custom` has its own range. */
export function windowRange(
  key: Exclude<WindowKey, 'custom'>,
  now: number,
  cut?: PeriodCut,
): TimeRange {
  const dur = ROLLING[key];
  if (dur) return { from: now - dur, to: now };
  // today and yesterday are cut on the production day of the site (F-1b)
  if (cut && (key === 'today' || key === 'yesterday')) {
    const r = resolvePeriod(key, now, 'none', cut).current;
    return key === 'today' ? { from: r.from, to: now } : { from: r.from, to: r.to };
  }
  const today = startOfSiteDay(now);
  return key === 'today' ? { from: today, to: now } : { from: today - DAY, to: today };
}

/** Range centred on an instant: the event deep link (+/- 1 h by default). */
export function centredRange(at: number, halfSpanMs = HOUR): TimeRange {
  return { from: at - halfSpanMs, to: at + halfSpanMs };
}

/** "2026-12-03T14:30" in site time, for <input type="datetime-local">. */
export function toDateTimeInput(ms: number): string {
  return new Date(ms + SITE_OFFSET_MS).toISOString().slice(0, 16);
}

export function fromDateTimeInput(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(s);
  if (!m) return null;
  return Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!) - SITE_OFFSET_MS;
}

/** Why a custom range cannot be shown, or null when it is fine. */
export function rangeProblem(r: TimeRange | null): string | null {
  if (!r) return 'Enter a valid start and end time.';
  if (r.to <= r.from) return 'The end must be after the start.';
  if (r.to - r.from > MAX_CUSTOM_DAYS * DAY)
    return `Pick a range of ${MAX_CUSTOM_DAYS} days or less.`;
  return null;
}

/** An instant from a deep-link value: epoch ms or an ISO string. */
export function parseInstant(v: string | null): number | null {
  if (!v) return null;
  const n = /^\d{10,}$/.test(v) ? Number(v) : Date.parse(v);
  return Number.isFinite(n) ? n : null;
}

/* ---------- series ---------- */

export interface SeriesSpec {
  /** Stable id: the selection id. */
  id: string;
  name: string;
  deviceIds: string[];
}

export interface SeriesData {
  id: string;
  name: string;
  unit: string;
  /** [ts, avg|null] per point, ascending. */
  points: Array<[number, number | null]>;
  /** Latest reading in the window (never a gap filled with 0). */
  latest: { ts: number; value: number } | null;
  max: number | null;
  /** Meters in the group that returned nothing (missing tag or request failed). */
  missing: string[];
}

const pointsOf = (t: Trend | undefined): Array<[number, number | null]> =>
  (t?.points ?? []).map((p: TrendPoint) => [Date.parse(p.ts), p.avg]);

/**
 * One series from the trends of its meters. A single meter is drawn as is. A group is the sum of its
 * meters per timestamp, and a timestamp where any meter has no reading stays a gap rather than a
 * misleadingly low total.
 */
export function buildSeries(
  spec: SeriesSpec,
  trends: ReadonlyMap<string, Trend | undefined>,
  fallbackUnit: string,
): SeriesData {
  const missing = spec.deviceIds.filter((d) => !trends.get(d));
  let points: Array<[number, number | null]>;
  if (spec.deviceIds.length === 1) {
    points = pointsOf(trends.get(spec.deviceIds[0]!));
  } else {
    const sums = new Map<number, number | null>();
    for (const d of spec.deviceIds) {
      for (const [ts, v] of pointsOf(trends.get(d))) {
        if (!sums.has(ts)) sums.set(ts, 0);
        const cur = sums.get(ts);
        sums.set(ts, cur === null || cur === undefined || v === null ? null : cur + v);
      }
    }
    points = [...sums.entries()].sort((a, b) => a[0] - b[0]);
    if (missing.length > 0) points = points.map(([ts]) => [ts, null]);
  }
  let latest: SeriesData['latest'] = null;
  let max: number | null = null;
  for (const [ts, v] of points) {
    if (v === null) continue;
    latest = { ts, value: v };
    if (max === null || v > max) max = v;
  }
  const unit =
    spec.deviceIds.map((d) => trends.get(d)?.unit).find((u) => u != null) ?? fallbackUnit;
  return { id: spec.id, name: spec.name, unit: unit ?? '', points, latest, max, missing };
}

/** Timestamps across every series, ascending and distinct: the rows of the table and the CSV. */
export function unionTimes(series: readonly SeriesData[]): number[] {
  const set = new Set<number>();
  for (const s of series) for (const [ts] of s.points) set.add(ts);
  return [...set].sort((a, b) => a - b);
}

const csvCell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** CSV of exactly the points on the chart: one row per timestamp, empty cell where a series has no reading. */
export function trendCsv(series: readonly SeriesData[], quantityLabel: string): string {
  const times = unionTimes(series);
  const head = [
    'time (Asia/Karachi)',
    ...series.map((s) => csvCell(`${s.name} ${quantityLabel}${s.unit ? ` (${s.unit})` : ''}`)),
  ];
  const lookups = series.map((s) => new Map(s.points));
  const rows = times.map((ts) => [
    toSiteIso(ts),
    ...lookups.map((m) => {
      const v = m.get(ts);
      return v === null || v === undefined ? '' : String(Math.round(v * 1000) / 1000);
    }),
  ]);
  return [head, ...rows].map((r) => r.join(',')).join('\r\n') + '\r\n';
}
