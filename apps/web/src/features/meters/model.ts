import type { DeviceLatest, DeviceTag, TrendPoint } from '@/shared/api/types';
import type { LiveDevice } from '@/shared/live/store';
import { isDisplayable } from '@/shared/lib/quality';

/** One reading as the page uses it, whichever source it came from. */
export interface Reading {
  value: number | null;
  quality: number;
  /** ISO time of the sample, null when unknown. */
  time: string | null;
  unit: string | null;
}
export type Readings = Record<string, Reading>;

/**
 * Merge /latest (baseline) with the live store (newer wins). The live store carries no units,
 * so units come from /latest or the tag list.
 */
export function mergeReadings(
  latest: DeviceLatest | undefined,
  live: LiveDevice | undefined,
  tags: DeviceTag[] = [],
): Readings {
  const out: Readings = {};
  for (const t of tags) out[t.key] = { value: null, quality: 2, time: null, unit: t.unit };
  for (const v of latest?.values ?? []) {
    out[v.key] = { value: v.value, quality: v.quality, time: v.time, unit: v.unit };
  }
  for (const [key, lv] of Object.entries(live?.values ?? {})) {
    const cur = out[key];
    const curT = cur?.time ? Date.parse(cur.time) : -Infinity;
    if (cur && Date.parse(lv.t) < curT) continue;
    out[key] = { value: lv.v, quality: lv.q, time: lv.t, unit: cur?.unit ?? null };
  }
  return out;
}

/** Value usable as a number, otherwise null. Bad/missing is never turned into 0. */
export function usable(r: Reading | undefined): number | null {
  return r && isDisplayable(r.quality, r.value) ? r.value : null;
}

/** Convert a counter reading to kWh / kVARh. Wh/VARh counters are divided by 1000. */
export function counterToK(r: Reading | undefined): number | null {
  const v = usable(r);
  if (v === null) return null;
  const u = r?.unit ?? '';
  return u === 'Wh' || u === 'VARh' ? v / 1000 : v;
}

export interface PhaseRow {
  key: string;
  label: string;
  value: number | null;
  quality: number;
  /** Signed deviation from the mean of the usable phases, percent. Null when not computable. */
  devPct: number | null;
}

export interface PhaseBalance {
  rows: PhaseRow[];
  mean: number | null;
  /** Largest absolute deviation from the mean, percent (NEMA-style unbalance). Null if < 2 usable phases. */
  unbalancePct: number | null;
  /** Largest usable value, for scaling bars. */
  max: number | null;
}

export function phaseBalance(
  phases: { key: string; label: string; reading: Reading | undefined }[],
): PhaseBalance {
  const vals = phases.map((p) => usable(p.reading));
  const good = vals.filter((v): v is number => v !== null);
  const mean = good.length ? good.reduce((a, b) => a + b, 0) / good.length : null;
  const canDev = good.length >= 2 && mean !== null && mean !== 0;
  const rows = phases.map((p, i) => {
    const v = vals[i] ?? null;
    return {
      key: p.key,
      label: p.label,
      value: v,
      quality: p.reading?.quality ?? 2,
      devPct:
        canDev && v !== null ? ((v - (mean as number)) / Math.abs(mean as number)) * 100 : null,
    };
  });
  const devs = rows.map((r) => r.devPct).filter((d): d is number => d !== null);
  return {
    rows,
    mean,
    unbalancePct: devs.length ? Math.max(...devs.map(Math.abs)) : null,
    max: good.length ? Math.max(...good) : null,
  };
}

export type BalanceTone = 'good' | 'warn' | 'bad';
/** Voltage should stay under 2 %, current under 10 % before it is worth a look. */
export function balanceTone(pct: number | null, warnAt: number, badAt: number): BalanceTone | null {
  if (pct === null) return null;
  return pct >= badAt ? 'bad' : pct >= warnAt ? 'warn' : 'good';
}

/* ---------------- Trend ---------------- */

export const TREND_TAGS = [
  { key: 'p_total', label: 'Power', short: 'kW' },
  { key: 'v_ln_avg', label: 'Voltage', short: 'V' },
  { key: 'i_avg', label: 'Current', short: 'A' },
  { key: 'freq', label: 'Frequency', short: 'Hz' },
  { key: 'pf_total', label: 'Power factor', short: 'PF' },
] as const;

export const TREND_RANGES = [
  { key: '1h', label: '1 h', ms: 3_600_000 },
  { key: '24h', label: '24 h', ms: 86_400_000 },
  { key: '7d', label: '7 d', ms: 7 * 86_400_000 },
  { key: '30d', label: '30 d', ms: 30 * 86_400_000 },
] as const;
export type TrendRangeKey = (typeof TREND_RANGES)[number]['key'];

export function rangeWindow(range: TrendRangeKey, now = Date.now()): { from: string; to: string } {
  const r = TREND_RANGES.find((x) => x.key === range) ?? TREND_RANGES[0];
  return { from: new Date(now - r.ms).toISOString(), to: new Date(now).toISOString() };
}

/** Pakistan has no DST: UTC+5 all year. Shifting timestamps lets ECharts' UTC axis show site time. */
export const PKT_OFFSET_MS = 5 * 3_600_000;

export type SeriesPoint = [x: number, y: number | null];

export interface TrendSeries {
  avg: SeriesPoint[];
  /** min and (max - min) for a stacked band; null where there is no band. */
  bandLow: SeriesPoint[];
  bandSpan: SeriesPoint[];
  hasBand: boolean;
  /** True when at least one real value exists. */
  hasData: boolean;
}

const STEP_MS = { '1m': 60_000, '1h': 3_600_000, '1d': 86_400_000 } as const;

/**
 * Turn API points (plus optional live-tail points) into chart series in site time.
 * Buckets without good samples (null avg) and holes longer than 1.5 steps become null,
 * so the line breaks instead of bridging a gap.
 */
export function buildTrendSeries(
  points: TrendPoint[],
  resolution: keyof typeof STEP_MS = '1m',
  tail: { t: number; v: number }[] = [],
): TrendSeries {
  const step = STEP_MS[resolution] ?? STEP_MS['1m'];
  const avg: SeriesPoint[] = [];
  const bandLow: SeriesPoint[] = [];
  const bandSpan: SeriesPoint[] = [];
  let prevT: number | null = null;
  let hasBand = false;
  let hasData = false;

  const gap = (t: number) => {
    const x = t + PKT_OFFSET_MS;
    avg.push([x, null]);
    bandLow.push([x, null]);
    bandSpan.push([x, null]);
  };

  for (const p of points) {
    const t = Date.parse(p.ts);
    if (!Number.isFinite(t)) continue;
    if (prevT !== null && t - prevT > step * 1.5) gap(prevT + step);
    prevT = t;
    const x = t + PKT_OFFSET_MS;
    if (p.avg === null || p.nGood === 0) {
      avg.push([x, null]);
      bandLow.push([x, null]);
      bandSpan.push([x, null]);
      continue;
    }
    hasData = true;
    avg.push([x, p.avg]);
    if (p.min !== null && p.max !== null) {
      bandLow.push([x, p.min]);
      bandSpan.push([x, Math.max(0, p.max - p.min)]);
      if (p.max - p.min > 0) hasBand = true;
    } else {
      bandLow.push([x, null]);
      bandSpan.push([x, null]);
    }
  }

  // Live tail: only samples newer than the last stored bucket (plus one step of overlap guard).
  const lastStored = prevT === null ? -Infinity : prevT + step;
  let lastT = prevT;
  for (const s of tail) {
    if (s.t <= lastStored) continue;
    if (lastT !== null && s.t - lastT > Math.max(step * 1.5, 120_000)) gap(lastT + 1000);
    lastT = s.t;
    hasData = true;
    const x = s.t + PKT_OFFSET_MS;
    avg.push([x, s.v]);
    bandLow.push([x, null]);
    bandSpan.push([x, null]);
  }

  return { avg, bandLow, bandSpan, hasBand, hasData };
}

/** Format a PKT-shifted x value (see PKT_OFFSET_MS) as "02 Dec, 14:32:05" or time only. */
export function fmtShifted(x: number, withSeconds = false, withDate = true): string {
  const d = new Date(x);
  const p = (n: number) => String(n).padStart(2, '0');
  const mon = d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' });
  const time = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}${withSeconds ? `:${p(d.getUTCSeconds())}` : ''}`;
  return withDate ? `${p(d.getUTCDate())} ${mon}, ${time}` : time;
}

/* ---------------- Readings table ---------------- */

export const TAG_LABELS: Record<string, string> = {
  p_total: 'Active power total',
  p_a: 'Active power L1',
  p_b: 'Active power L2',
  p_c: 'Active power L3',
  q_total: 'Reactive power total',
  s_total: 'Apparent power total',
  pf_total: 'Power factor total',
  pf_total_lead: 'Power factor lead flag',
  p_dmd_present: 'Demand present',
  p_dmd_peak: 'Demand peak',
  v_an: 'Voltage L1-N',
  v_bn: 'Voltage L2-N',
  v_cn: 'Voltage L3-N',
  v_ln_avg: 'Voltage L-N average',
  v_ab: 'Voltage L1-L2',
  v_bc: 'Voltage L2-L3',
  v_ca: 'Voltage L3-L1',
  v_ll_avg: 'Voltage L-L average',
  i_a: 'Current L1',
  i_b: 'Current L2',
  i_c: 'Current L3',
  i_n: 'Current neutral',
  i_avg: 'Current average',
  freq: 'Frequency',
  e_act_del: 'Active energy delivered',
  e_act_rec: 'Active energy received',
  e_react_del: 'Reactive energy delivered',
  e_react_rec: 'Reactive energy received',
};

export interface ReadingRow {
  key: string;
  label: string;
  value: number | null;
  unit: string;
  quality: number;
  time: string | null;
}

/** Every tag known from /tags and /latest, sorted by key. Counters are shown in kWh / kVARh. */
export function buildReadingRows(readings: Readings): ReadingRow[] {
  return Object.keys(readings)
    .sort()
    .map((key) => {
      const r = readings[key]!;
      const counter = r.unit === 'Wh' || r.unit === 'VARh';
      return {
        key,
        label: TAG_LABELS[key] ?? key,
        value: counter ? counterToK(r) : usable(r),
        unit: counter ? (r.unit === 'Wh' ? 'kWh' : 'kVARh') : (r.unit ?? ''),
        quality: r.quality,
        time: r.time,
      };
    });
}

/** Worst quality code across readings, to summarise health in one badge. */
export function problemCount(readings: Readings): number {
  return Object.values(readings).filter((r) => r.quality !== 0).length;
}
