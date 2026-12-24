import {
  GAP_MDI_NOTE,
  GAP_OVER_24H_WARNING,
  GAP_WARNING_MINUTES,
  NODE_ENERGY_COUNTER_UNITS,
  estimatedEnergyNote,
  gapStats,
  productionBucketStarts,
  productionMonthBucketStarts,
  productionDayAt,
  addLabelDays,
  periodNeedsSubHourData,
  productionDayByLabel,
  resolvePeriod,
  type PeriodCut,
} from '@qtech-ems/contracts';
import type { Energy, EnergyBucket, EnergyGrain } from '@/shared/api/types';
import { fmtKwh, type Formatted } from '@/shared/lib/format';

/* Site time is Asia/Karachi: UTC+5 all year, no DST, so fixed-offset arithmetic is exact. */
const SITE_OFFSET_MS = 5 * 3_600_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const MAX_HOUR_SPAN_DAYS = 62;

export type MetricKey = 'e_act_del' | 'e_act_rec' | 'e_react_del';

export interface MetricInfo {
  key: MetricKey;
  label: string;
  /** Unit family shown to the user. */
  unit: 'kWh' | 'kvarh';
}

export const METRICS: MetricInfo[] = [
  { key: 'e_act_del', label: 'Active, delivered', unit: 'kWh' },
  { key: 'e_act_rec', label: 'Active, received', unit: 'kWh' },
  { key: 'e_react_del', label: 'Reactive', unit: 'kvarh' },
];

export const metricInfo = (k: MetricKey): MetricInfo => METRICS.find((m) => m.key === k)!;

/** kWh/MWh formatter that swaps the unit prefix for reactive energy. */
export function fmtEnergy(
  v: number | null | undefined,
  unit: MetricInfo['unit'] = 'kWh',
): Formatted {
  const f = fmtKwh(v);
  return unit === 'kWh' ? f : { ...f, unit: f.unit.replace('Wh', 'varh') };
}

/* ---------- site-time helpers ---------- */

/** Site-local calendar parts of an instant. */
export function sitePartsOf(ms: number) {
  const d = new Date(ms + SITE_OFFSET_MS);
  return {
    y: d.getUTCFullYear(),
    m: d.getUTCMonth(),
    d: d.getUTCDate(),
    h: d.getUTCHours(),
    wd: d.getUTCDay(),
  };
}

/** Epoch ms of site-local midnight for a calendar date. */
export function siteMidnight(y: number, m: number, d: number): number {
  return Date.UTC(y, m, d) - SITE_OFFSET_MS;
}

export function startOfSiteDay(ms: number): number {
  const p = sitePartsOf(ms);
  return siteMidnight(p.y, p.m, p.d);
}

export function startOfSiteMonth(ms: number): number {
  const p = sitePartsOf(ms);
  return siteMidnight(p.y, p.m, 1);
}

/** ISO string with the +05:00 offset, as the API expects. */
export function toSiteIso(ms: number): string {
  const d = new Date(ms + SITE_OFFSET_MS);
  return `${d.toISOString().slice(0, 19)}+05:00`;
}

/** "2026-12-02" for <input type="date"> */
export function toDateInput(ms: number): string {
  return new Date(ms + SITE_OFFSET_MS).toISOString().slice(0, 10);
}

export function fromDateInput(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  return siteMidnight(+m[1]!, +m[2]! - 1, +m[3]!);
}

/* ---------- ranges ---------- */

export type PresetKey = 'today' | 'yesterday' | '7d' | 'month' | '30d' | 'custom';

export const PRESETS: { key: PresetKey; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: '7d', label: 'Last 7 days' },
  { key: 'month', label: 'This month' },
  { key: '30d', label: 'Last 30 days' },
  { key: 'custom', label: 'Custom' },
];

export interface Range {
  from: number;
  /** exclusive */
  to: number;
  /** Set when the range is cut on the production day (F-1b): a "day" bucket then starts at the day start. */
  cut?: PeriodCut;
  /** With `cut`: a "month" bucket is a production month too (reports, F-1c). Other screens keep midnight months. */
  cutMonths?: boolean;
}

/**
 * Range for a preset, relative to `now`. With the site's calendar (`cut`), every preset is cut on the production
 * day (F-1b, owner answer C3); this month runs from the production month start to the end of the running
 * production day. A half-hour day start keeps the last 7 and 30 days on midnights (hourly data cannot split it).
 */
export function presetRange(
  key: Exclude<PresetKey, 'custom'>,
  now: number,
  cut?: PeriodCut,
): Range {
  const today = startOfSiteDay(now);
  if (cut && (key === 'today' || key === 'yesterday' || key === 'month')) {
    const r = resolvePeriod(key === 'month' ? 'this_month' : key, now, 'none', cut);
    const to = key === 'month' ? productionDayAt(cut.rules, cut.timeZone, now).end : r.current.to;
    return { from: r.current.from, to, cut };
  }
  if (cut && (key === '7d' || key === '30d')) {
    const r = resolvePeriod(key === '7d' ? 'last_7d' : 'last_30d', now, 'none', cut);
    if (r.cut) return { from: r.current.from, to: r.current.to, cut };
  }
  switch (key) {
    case 'today':
      return { from: today, to: today + DAY };
    case 'yesterday':
      return { from: today - DAY, to: today };
    case '7d':
      return { from: today - 6 * DAY, to: today + DAY };
    case 'month':
      return { from: startOfSiteMonth(now), to: today + DAY };
    case '30d':
      return { from: today - 29 * DAY, to: today + DAY };
  }
}

/**
 * Custom range from two inclusive site-date inputs; null when invalid. With the calendar it runs from the day start
 * of the first date to the day start after the last (owner answer C3). `cut` is set on the range only while its day
 * buckets can be added up from hours (62 days); a longer range keeps midnight day bars inside the same window.
 */
export function customRange(fromDate: string, toDate: string, cut?: PeriodCut): Range | null {
  const a = fromDateInput(fromDate);
  const b = fromDateInput(toDate);
  if (a === null || b === null || b < a) return null;
  if (cut) {
    const from = productionDayByLabel(cut.rules, cut.timeZone, fromDate).start;
    const to = productionDayByLabel(cut.rules, cut.timeZone, addLabelDays(toDate, 1)).start;
    if (!periodNeedsSubHourData(cut, from, to))
      return to - from <= MAX_HOUR_SPAN_DAYS * DAY ? { from, to, cut } : { from, to };
  }
  return { from: a, to: b + DAY };
}

export function spanDays(r: Range): number {
  return (r.to - r.from) / DAY;
}

export function hourGrainAllowed(r: Range): boolean {
  return spanDays(r) <= MAX_HOUR_SPAN_DAYS;
}

/** Sensible grain after picking a preset. */
export function defaultGrain(key: PresetKey): EnergyGrain {
  return key === 'today' || key === 'yesterday' ? 'hour' : 'day';
}

/* ---------- axis ---------- */

export function floorToGrain(ms: number, grain: EnergyGrain): number {
  if (grain === 'hour') return Math.floor((ms + SITE_OFFSET_MS) / HOUR) * HOUR - SITE_OFFSET_MS;
  if (grain === 'day') return startOfSiteDay(ms);
  return startOfSiteMonth(ms);
}

export function nextBucket(ms: number, grain: EnergyGrain): number {
  if (grain === 'hour') return ms + HOUR;
  if (grain === 'day') return ms + DAY;
  const p = sitePartsOf(ms);
  return siteMidnight(p.y, p.m + 1, 1);
}

/** All bucket starts covering [from, to). */
export function bucketStarts(range: Range, grain: EnergyGrain): number[] {
  if (range.cut && grain === 'day')
    return productionBucketStarts(range.from, range.to, 'day', range.cut);
  if (range.cut && range.cutMonths && grain === 'month')
    return productionMonthBucketStarts(range.cut, range.from, range.to);
  const out: number[] = [];
  for (let t = floorToGrain(range.from, grain); t < range.to; t = nextBucket(t, grain)) out.push(t);
  return out;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const p2 = (n: number) => String(n).padStart(2, '0');

/** Short axis label. */
export function bucketLabel(ms: number, grain: EnergyGrain, multiDay = false): string {
  const p = sitePartsOf(ms);
  if (grain === 'hour') return multiDay ? `${p.d} ${MONTHS[p.m]} ${p2(p.h)}:00` : `${p2(p.h)}:00`;
  if (grain === 'day') return `${WEEKDAYS[p.wd]} ${p.d} ${MONTHS[p.m]}`;
  return `${MONTHS[p.m]} ${p.y}`;
}

/** Long label for tooltips and CSV. */
export function bucketLabelLong(ms: number, grain: EnergyGrain): string {
  const p = sitePartsOf(ms);
  const date = `${WEEKDAYS[p.wd]} ${p.d} ${MONTHS[p.m]} ${p.y}`;
  if (grain === 'hour') return `${date}, ${p2(p.h)}:00 to ${p2((p.h + 1) % 24)}:00`;
  if (grain === 'day') return date;
  return `${MONTHS[p.m]} ${p.y}`;
}

/* ---------- model ---------- */

export interface MeterInfo {
  id: string;
  name: string;
}

export interface Cell {
  /** In kWh/kvarh; null = no data (never 0). */
  value: number | null;
  /** Bucket is incomplete (missing minutes, gap or reset). */
  partial: boolean;
  gap: boolean;
  /** Estimated (gap) minutes in the bucket (the bucket's nGap). */
  gapMinutes: number;
  /** The bucket is part of a run of estimated buckets longer than 24 hours. */
  longGap: boolean;
  reset: boolean;
  minutes: number;
  expectedMinutes: number;
}

export interface Row {
  ts: number;
  label: string;
  longLabel: string;
  cells: Record<string, Cell>;
  /** Sum of the meters that have a value; null when none do. */
  total: number | null;
  partial: boolean;
  gap: boolean;
  reset: boolean;
}

export interface MeterTotal {
  id: string;
  name: string;
  total: number | null;
  /** Share of the grand total, 0..100; null when unknown. */
  share: number | null;
  partialBuckets: number;
  gapBuckets: number;
  /** Estimated minutes in the shown period (sum of the bucket nGap). */
  gapMinutes: number;
  /** Longest run of estimated buckets, in minutes. */
  longestGapMinutes: number;
  resetBuckets: number;
  missingBuckets: number;
  peak: { ts: number; value: number } | null;
}

export interface EnergyModel {
  grain: EnergyGrain;
  metric: MetricKey;
  rows: Row[];
  meters: MeterTotal[];
  total: number | null;
  peak: { ts: number; value: number; label: string } | null;
  partialBuckets: number;
  flaggedBuckets: number;
  /** Most estimated minutes any meter has in the shown period, and its longest run (24 h warning). */
  gapMinutes: number;
  longestGapMinutes: number;
}

/**
 * Counter-unit decimal string -> the k-unit (kWh, kvarh or kVAh), using the API's unit map. Falls back to
 * energyKwh. null when the unit is unknown or the value unusable; never 0.
 */
export function bucketKwh(b: EnergyBucket, unit: string | null): number | null {
  const u = unit ? NODE_ENERGY_COUNTER_UNITS[unit] : undefined;
  if (u && b.energy !== null && b.energy !== undefined) {
    const n = Number(b.energy);
    if (Number.isFinite(n)) return n * u[0];
  }
  if (typeof b.energyKwh === 'number' && Number.isFinite(b.energyKwh)) return b.energyKwh;
  return null;
}

const emptyCell = (): Cell => ({
  value: null,
  partial: false,
  gap: false,
  gapMinutes: 0,
  longGap: false,
  reset: false,
  minutes: 0,
  expectedMinutes: 0,
});

/**
 * Align API series onto a complete bucket axis. Empty buckets before the first datum and after `now` are
 * trimmed, then the window is widened to `minBuckets` (default 12) so a young day still reads well. Missing data
 * stays null and is never drawn as 0.
 */
export function buildEnergyModel(
  data: Energy | undefined,
  meters: MeterInfo[],
  opts: {
    range: Range;
    grain: EnergyGrain;
    metric: MetricKey;
    now?: number;
    trim?: boolean;
    minBuckets?: number;
  },
): EnergyModel {
  const { range, grain, metric } = opts;
  const now = opts.now ?? Date.now();
  const starts = bucketStarts(range, grain);
  const multiDay = grain === 'hour' && spanDays(range) > 1;

  const byMeter = new Map<string, Map<number, { b: EnergyBucket; unit: string | null }>>();
  for (const t of data?.tags ?? []) {
    if (t.tagKey !== metric) continue;
    const m = byMeter.get(t.deviceId) ?? new Map();
    for (const b of t.series) m.set(Date.parse(b.ts), { b, unit: t.unit });
    byMeter.set(t.deviceId, m);
  }

  let rows: Row[] = starts.map((ts) => {
    const cells: Record<string, Cell> = {};
    let total: number | null = null;
    let partial = false;
    let gap = false;
    let reset = false;
    for (const mt of meters) {
      const hit = byMeter.get(mt.id)?.get(ts);
      if (!hit) {
        cells[mt.id] = emptyCell();
        continue;
      }
      const { b, unit } = hit;
      const value = bucketKwh(b, unit);
      const cell: Cell = {
        value,
        partial: !b.complete,
        gap: b.nGap > 0,
        gapMinutes: b.nGap,
        longGap: false,
        reset: b.nReset > 0,
        minutes: b.minutes,
        expectedMinutes: b.expectedMinutes,
      };
      cells[mt.id] = cell;
      if (value !== null) total = (total ?? 0) + value;
      partial ||= cell.partial;
      gap ||= cell.gap;
      reset ||= cell.reset;
    }
    return {
      ts,
      label: bucketLabel(ts, grain, multiDay),
      longLabel: bucketLabelLong(ts, grain),
      cells,
      total,
      partial,
      gap,
      reset,
    };
  });

  if (opts.trim !== false) {
    const hasData = (r: Row) => meters.some((m) => r.cells[m.id]!.value !== null);
    const first = rows.findIndex(hasData);
    if (first === -1) {
      rows = [];
    } else {
      let last = rows.length - 1;
      while (last > first && !hasData(rows[last]!) && rows[last]!.ts > now) last--;
      // Keep the chart readable on a young day: widen to a minimum, later hours first.
      const min = opts.minBuckets ?? 12;
      let lo = first;
      let hi = last;
      while (hi - lo + 1 < min && (lo > 0 || hi < rows.length - 1)) {
        if (hi < rows.length - 1) hi++;
        else lo--;
      }
      rows = rows.slice(lo, hi + 1);
    }
  }

  // estimated minutes and the 24 h warning, per meter over the shown rows
  const gapByMeter = new Map<string, ReturnType<typeof gapStats>>();
  for (const mt of meters) {
    const st = gapStats(
      rows.map((r) => ({
        gapMinutes: r.cells[mt.id]!.gapMinutes,
        expectedMinutes: r.cells[mt.id]!.expectedMinutes,
      })),
    );
    gapByMeter.set(mt.id, st);
    rows.forEach((r, i) => {
      if (st.inLong[i]) r.cells[mt.id]!.longGap = true;
    });
  }

  // totals
  const grand = rows.reduce<number | null>(
    (a, r) => (r.total === null ? a : (a ?? 0) + r.total),
    null,
  );
  const meterTotals: MeterTotal[] = meters.map((mt) => {
    let total: number | null = null;
    let partialBuckets = 0;
    let gapBuckets = 0;
    let resetBuckets = 0;
    let missingBuckets = 0;
    let peak: MeterTotal['peak'] = null;
    for (const r of rows) {
      const c = r.cells[mt.id]!;
      if (c.value === null) {
        // only a hole when the site was reporting and the bucket is not in the future
        if (r.total !== null && r.ts <= now) missingBuckets++;
        continue;
      }
      total = (total ?? 0) + c.value;
      if (c.partial) partialBuckets++;
      if (c.gap) gapBuckets++;
      if (c.reset) resetBuckets++;
      if (!peak || c.value > peak.value) peak = { ts: r.ts, value: c.value };
    }
    return {
      id: mt.id,
      name: mt.name,
      total,
      share: total !== null && grand !== null && grand > 0 ? (total / grand) * 100 : null,
      partialBuckets,
      gapBuckets,
      gapMinutes: gapByMeter.get(mt.id)!.total,
      longestGapMinutes: gapByMeter.get(mt.id)!.longest,
      resetBuckets,
      missingBuckets,
      peak,
    };
  });

  let peak: EnergyModel['peak'] = null;
  for (const r of rows) {
    if (r.total !== null && (!peak || r.total > peak.value))
      peak = { ts: r.ts, value: r.total, label: r.longLabel };
  }

  return {
    grain,
    metric,
    rows,
    meters: meterTotals,
    total: grand,
    peak,
    partialBuckets: rows.filter((r) => r.partial).length,
    flaggedBuckets: rows.filter((r) => r.gap || r.reset).length,
    gapMinutes: Math.max(0, ...meterTotals.map((m) => m.gapMinutes)),
    longestGapMinutes: Math.max(0, ...meterTotals.map((m) => m.longestGapMinutes)),
  };
}

/** Plain-language note for a cell/bucket, used by tooltips and the table. */
export function flagNotes(c: {
  gap: boolean;
  gapMinutes?: number;
  longGap?: boolean;
  reset: boolean;
  partial: boolean;
  minutes: number;
  expectedMinutes: number;
}): string[] {
  const out: string[] = [];
  if (c.reset)
    out.push(
      'Meter counter reset in this period. The reset is excluded from the total, not counted as a spike.',
    );
  if (c.gap) {
    out.push(
      `Communication gap in this period. ${estimatedEnergyNote(c.gapMinutes ?? 0)}. ${GAP_MDI_NOTE}${
        c.longGap || (c.gapMinutes ?? 0) > GAP_WARNING_MINUTES ? `. ${GAP_OVER_24H_WARNING}` : ''
      }.`,
    );
  }
  if (c.partial && !c.gap && !c.reset)
    out.push(`Partial: ${c.minutes} of ${c.expectedMinutes} minutes reported.`);
  return out;
}

/* ---------- CSV ---------- */

function csvCell(s: string): string {
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV of the shown data. Missing values are empty cells, not 0. */
export function energyCsv(
  model: EnergyModel,
  meters: MeterInfo[],
  unit: MetricInfo['unit'],
): string {
  const head = [
    'bucket_start',
    ...meters.map((m) => `${m.name} (${unit})`),
    `total (${unit})`,
    'complete',
    'flags',
  ];
  const lines = [head.map(csvCell).join(',')];
  const num = (v: number | null) => (v === null ? '' : v.toFixed(3));
  for (const r of model.rows) {
    if (r.total === null) continue; // padded empty buckets are not data
    const flags = [r.partial ? 'partial' : '', r.gap ? 'gap' : '', r.reset ? 'reset' : '']
      .filter(Boolean)
      .join(' ');
    lines.push(
      [
        toSiteIso(r.ts),
        ...meters.map((m) => num(r.cells[m.id]!.value)),
        num(r.total),
        r.partial ? 'false' : 'true',
        flags,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}
