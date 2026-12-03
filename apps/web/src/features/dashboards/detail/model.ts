/** Pure helpers for the detail views. Missing data stays null: never drawn, summed or averaged as 0. */
import { siteParts } from '@qtech-ems/contracts';
import type { Point } from '@/design/charts';
import { fmtNumber } from '@/shared/lib/format';
import { dayLabel, hhmm } from '../gadgets/model';
import type { SummaryItem } from './types';

export type CombineMode = 'sum' | 'avg' | 'max';

/** Pointwise combination on a shared time axis; a timestamp missing (or null) in any series is a gap. */
export function combinePoints(series: Point[][], mode: CombineMode): Point[] {
  if (series.length === 0) return [];
  if (series.length === 1) return series[0]!;
  const maps = series.map((s) => new Map(s));
  const times = [...new Set(series.flatMap((s) => s.map((p) => p[0])))].sort((a, b) => a - b);
  return times.map((t): Point => {
    const vals: number[] = [];
    for (const m of maps) {
      const v = m.get(t);
      if (v === null || v === undefined) return [t, null];
      vals.push(v);
    }
    const sum = vals.reduce((a, b) => a + b, 0);
    return [t, mode === 'avg' ? sum / vals.length : mode === 'max' ? Math.max(...vals) : sum];
  });
}

export interface SeriesStats {
  min: { value: number; ts: number } | null;
  max: { value: number; ts: number } | null;
  avg: number | null;
  latest: { value: number; ts: number } | null;
  /** Points with a reading / points on the axis. */
  present: number;
  total: number;
  /** present / total as 0..100; null with an empty axis. */
  qualityPct: number | null;
}

export function seriesStats(points: Point[]): SeriesStats {
  let min: SeriesStats['min'] = null;
  let max: SeriesStats['max'] = null;
  let latest: SeriesStats['latest'] = null;
  let sum = 0;
  let present = 0;
  for (const [ts, v] of points) {
    if (v === null || !Number.isFinite(v)) continue;
    present += 1;
    sum += v;
    if (min === null || v < min.value) min = { value: v, ts };
    if (max === null || v > max.value) max = { value: v, ts };
    if (latest === null || ts >= latest.ts) latest = { value: v, ts };
  }
  return {
    min,
    max,
    avg: present ? sum / present : null,
    latest,
    present,
    total: points.length,
    qualityPct: points.length ? (present / points.length) * 100 : null,
  };
}

export const fmtDigits = (v: number | null | undefined, digits: number, unit = '') =>
  v === null || v === undefined || !Number.isFinite(v)
    ? '—'
    : `${fmtNumber(v, digits)}${unit ? (unit === '%' ? '%' : ` ${unit}`) : ''}`;

export const fmtQuality = (pct: number | null) =>
  pct === null ? '—' : `${fmtNumber(pct, pct >= 99.95 || pct === 0 ? 0 : 1)}%`;

/** "Wed 2 Dec 16:25": a day and a clock, in site time. */
export const fmtStamp = (ts: number) => `${dayLabel(ts)} ${hhmm(ts)}`;

/** The summary entries shared by every time-series view. */
export function statSummary(
  s: SeriesStats,
  digits: number,
  unit: string,
  opts: { latest?: boolean } = {},
): SummaryItem[] {
  return [
    ...(opts.latest
      ? [
          {
            label: 'Latest',
            value: fmtDigits(s.latest?.value, digits, unit),
            note: s.latest ? fmtStamp(s.latest.ts) : undefined,
          },
        ]
      : []),
    {
      label: 'Minimum',
      value: fmtDigits(s.min?.value, digits, unit),
      note: s.min ? fmtStamp(s.min.ts) : undefined,
    },
    {
      label: 'Maximum',
      value: fmtDigits(s.max?.value, digits, unit),
      note: s.max ? `Peak ${fmtStamp(s.max.ts)}` : undefined,
    },
    { label: 'Average', value: fmtDigits(s.avg, digits, unit) },
    {
      label: 'Data quality',
      value: fmtQuality(s.qualityPct),
      note: `${s.present} of ${s.total} intervals with a reading`,
    },
  ];
}

/** Power in kW when the trend unit is W, kW or MW; other units are kept as they are. */
export function powerFactorOf(unit: string | null): { factor: number; unit: string } | null {
  if (unit === 'W') return { factor: 0.001, unit: 'kW' };
  if (unit === 'MW') return { factor: 1000, unit: 'kW' };
  if (unit === 'kW') return { factor: 1, unit: 'kW' };
  return null;
}

const p2 = (n: number) => String(n).padStart(2, '0');

/** "2026-12-02 16:00" in site time: readable and unambiguous in a table and in a spreadsheet. */
export function fmtSiteDateTime(ts: number): string {
  const p = siteParts(ts);
  return `${p.y}-${p2(p.m + 1)}-${p2(p.d)} ${hhmm(ts)}`;
}

/** "2026-12-02" in site time. */
export function fmtSiteDate(ts: number): string {
  const p = siteParts(ts);
  return `${p.y}-${p2(p.m + 1)}-${p2(p.d)}`;
}
