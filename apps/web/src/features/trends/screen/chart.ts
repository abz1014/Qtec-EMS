/* eslint-disable @typescript-eslint/no-explicit-any -- ECharts option objects are loose by nature */
import type { TrendBatchResponse, TrendSeriesResult } from '@qtech-ems/contracts';
import { nullGaps, readPresetColors, siteAxisLabel, type PresetColors } from '@/design/charts';
import { escapeHtml, fmtDateTime, fmtNum } from '../v2/model';

/** One plotted point: epoch ms, value (null = no reading, never 0) and the number of good samples behind it. */
export interface XY {
  t: number;
  v: number | null;
  n?: number;
}

const MIN = 60_000;
const HOUR = 60 * MIN;

/** Length of one point of a response resolution. */
export const stepOf = (r: TrendBatchResponse['resolution'] | undefined): number =>
  r === '1d' ? 24 * HOUR : r === '1h' ? HOUR : MIN;

/**
 * The points of one series. A bucket with no good sample (`nGood` 0), or with no average, has no value: it is a gap.
 * A stale or comm-fail reading never reaches the chart as a live value.
 */
export function pointsOf(s: TrendSeriesResult | undefined, field: 'avg' | 'max' = 'avg'): XY[] {
  return (s?.points ?? []).map((p) => {
    const raw = field === 'max' ? (p.max ?? p.avg) : p.avg;
    const ok = typeof raw === 'number' && Number.isFinite(raw) && !(p.nGood === 0);
    return {
      t: Date.parse(p.ts),
      v: ok ? raw : null,
      ...(typeof p.nGood === 'number' ? { n: p.nGood } : {}),
    };
  });
}

/**
 * Inserts a null point after any point that is followed by more than 1.5 steps of nothing, so the line breaks there
 * instead of being drawn straight across the missing time. The chart axis is a real time axis; a gap is a break.
 */
export function breakGaps(points: readonly XY[], step: number): XY[] {
  const out: XY[] = [];
  points.forEach((p, i) => {
    out.push(p);
    const next = points[i + 1];
    if (next && next.t - p.t > step * 1.5) out.push({ t: p.t + step, v: null });
  });
  return out;
}

/** Spans (start, end) where no series has a reading: runs of nothing, bounded by the readings around them. */
export function noDataBands(
  all: ReadonlyArray<readonly XY[]>,
  step: number,
): Array<[number, number]> {
  const have = new Map<number, boolean>();
  for (const pts of all)
    for (const p of pts)
      have.set(p.t, (have.get(p.t) ?? false) || (p.v !== null && Number.isFinite(p.v)));
  const merged = [...have.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, ok]) => ({ t, v: ok ? 1 : null }));
  return nullGaps(breakGaps(merged, step).map((p) => [p.t, p.v] as [number, number | null]));
}

export interface ExploreSeries {
  name: string;
  color: string;
  unit: string;
  dp: number;
  /** 0 = left axis, 1 = right axis. */
  axis: 0 | 1;
  points: XY[];
  dashed?: boolean;
  area?: boolean;
  /** A reference line (contract MDI): drawn, but it never makes the chart "have data". */
  reference?: boolean;
  /** Draw as bars (energy); series with the same `stack` are piled up. */
  bar?: boolean;
  stack?: string;
  /** Lowest and highest reading of each point, drawn as a shaded band behind the line. */
  band?: ReadonlyArray<{ t: number; min: number | null; max: number | null }>;
}

export interface ExploreIn {
  series: ExploreSeries[];
  /** Axis titles, left then right (the unit of each). */
  axisTitles: string[];
  range: { from: number; to: number };
  step: number;
  mark?: { value: number; label: string } | null;
  band?: { from: number; to: number } | null;
  zoom?: { from: number; to: number } | null;
  withZoom?: boolean;
}

/** Axis titles whose scale follows the readings instead of starting at zero. */
const NARROW_BAND = ['V', 'Hz', 'Power factor'];

/** Series name prefix of the low/high band: never listed in the tooltip. */
const BAND = '__band';

/** Tooltip: time in site time, then value, unit and the good-sample count of each series at that time. */
export function exploreTooltip(unitOf: (i: number) => string, dpOf: (i: number) => number) {
  return (ps: any) => {
    const list: any[] = Array.isArray(ps) ? ps : [ps];
    const t = Array.isArray(list[0]?.value) ? list[0].value[0] : list[0]?.axisValue;
    let s = '<b>' + escapeHtml(typeof t === 'number' ? fmtDateTime(t) : '') + '</b>';
    for (const p of list) {
      if (String(p.seriesName).startsWith(BAND)) continue;
      const v = Array.isArray(p.value) ? p.value[1] : null;
      const n = Array.isArray(p.value) ? p.value[2] : undefined;
      const unit = unitOf(p.seriesIndex);
      s +=
        '<br/>' +
        p.marker +
        ' ' +
        escapeHtml(String(p.seriesName)) +
        ': <b>' +
        escapeHtml(typeof v === 'number' ? fmtNum(v, dpOf(p.seriesIndex)) : 'no reading') +
        '</b>' +
        (unit ? ' ' + escapeHtml(unit) : '') +
        (typeof v === 'number' && typeof n === 'number' ? ` <span>(${n} good)</span>` : '');
    }
    return s;
  };
}

/** The Trends chart: a real time axis (site time), gaps as breaks, one or two value axes, each with its unit. */
export function exploreOption(i: ExploreIn, C: PresetColors = readPresetColors()): any {
  const dayLabels = i.range.to - i.range.from >= 2 * 86_400_000;
  const axisCount = i.axisTitles.length >= 2 ? 2 : 1;
  const real = i.series.filter((s) => !s.reference);
  const bands = noDataBands(
    real.map((s) => s.points),
    i.step,
  );
  const series: any[] = i.series.map((s, k) => ({
    type: s.bar ? 'bar' : 'line',
    ...(s.stack ? { stack: s.stack } : {}),
    name: s.name,
    yAxisIndex: s.axis === 1 && axisCount === 2 ? 1 : 0,
    data: (s.reference || s.bar ? s.points : breakGaps(s.points, i.step)).map((p) => [
      p.t,
      p.v,
      p.n,
    ]),
    showSymbol: false,
    smooth: false,
    connectNulls: false,
    lineStyle: { width: 2, color: s.color, ...(s.dashed ? { type: 'dashed' } : {}) },
    itemStyle: { color: s.color },
    ...(s.area ? { areaStyle: { color: s.color, opacity: 0.12 } } : {}),
    ...(k === 0 && i.mark
      ? {
          markLine: {
            silent: true,
            symbol: 'none',
            lineStyle: { color: C.hi, type: 'dashed' },
            label: { formatter: i.mark.label, color: C.hi, fontSize: 11, position: 'insideEndTop' },
            data: [{ yAxis: i.mark.value }],
          },
        }
      : {}),
    ...(k === 0 && (bands.length > 0 || i.band)
      ? {
          markArea: {
            silent: true,
            data: [
              ...bands.map(([a, b]) => [
                { xAxis: a, itemStyle: { color: 'rgba(120, 130, 145, 0.12)' } },
                { xAxis: b },
              ]),
              ...(i.band
                ? [
                    [
                      { xAxis: i.band.from, itemStyle: { color: 'rgba(218, 90, 90, 0.10)' } },
                      { xAxis: i.band.to },
                    ],
                  ]
                : []),
            ],
          },
        }
      : {}),
  }));
  // The band is two stacked invisible lines: the lowest, then the distance to the highest filled in. They come after
  // the real series so that series indexes (tooltip, mark lines) stay those of `i.series`.
  i.series.forEach((s, k) => {
    if (!s.band) return;
    const line = {
      type: 'line',
      name: `${BAND}${k}`,
      yAxisIndex: series[k].yAxisIndex,
      stack: `${BAND}${k}`,
      stackStrategy: 'all',
      showSymbol: false,
      silent: true,
      connectNulls: false,
      lineStyle: { opacity: 0 },
      itemStyle: { color: s.color },
      tooltip: { show: false },
    };
    const ok = (p: { min: number | null; max: number | null }) => p.min !== null && p.max !== null;
    series.push(
      { ...line, data: s.band.map((p) => [p.t, ok(p) ? p.min : null]) },
      {
        ...line,
        areaStyle: { color: s.color, opacity: 0.16 },
        data: s.band.map((p) => [p.t, ok(p) ? p.max! - p.min! : null]),
      },
    );
  });
  const yAxis = Array.from({ length: axisCount }, (_, k) => ({
    type: 'value',
    name: i.axisTitles[k] ?? '',
    position: k === 1 ? 'right' : 'left',
    // voltage, frequency and power factor move in a narrow band: from zero they would be a flat line
    scale: NARROW_BAND.includes(i.axisTitles[k] ?? ''),
    nameTextStyle: { color: '#6b7280' },
    axisLabel: { color: '#6b7280', fontSize: 11 },
    splitLine: { show: k === 0 },
  }));
  const opt: any = {
    useUTC: true,
    animation: false,
    textStyle: { color: C.text },
    grid: {
      left: 8,
      right: axisCount === 2 ? 16 : 16,
      top: 28,
      bottom: i.withZoom === false ? 28 : 56,
      containLabel: true,
    },
    legend: { show: false },
    tooltip: {
      trigger: 'axis',
      formatter: exploreTooltip(
        (k) => i.series[k]?.unit ?? '',
        (k) => i.series[k]?.dp ?? 1,
      ),
    },
    xAxis: {
      type: 'time',
      min: i.range.from,
      max: i.range.to,
      axisLabel: { formatter: (v: number) => siteAxisLabel(v, dayLabels) },
    },
    yAxis,
    series,
  };
  if (i.withZoom !== false) {
    opt.dataZoom = [
      { type: 'inside' },
      { type: 'slider', height: 16, bottom: 6, borderColor: '#d6dbe1' },
    ];
    if (i.zoom)
      for (const z of opt.dataZoom)
        Object.assign(z, { startValue: i.zoom.from, endValue: i.zoom.to });
  }
  return opt;
}

export const csvNum = (v: number | null | undefined): number | '' =>
  v === null || v === undefined || !Number.isFinite(v) ? '' : Number(v.toFixed(3));

/** ECharts `dataZoom` event: true when the view shows less than the whole range (live mode pauses then). */
export function isZoomed(p: unknown): boolean {
  const e = p as { start?: number; end?: number; batch?: Array<{ start?: number; end?: number }> };
  const z = e.batch?.[0] ?? e;
  return (z.start ?? 0) > 0.01 || (z.end ?? 100) < 99.99;
}
