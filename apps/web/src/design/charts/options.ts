import type { EChartsCoreOption } from 'echarts/core';
import { siteParts } from '@qtech-ems/contracts';
import { animationOptions } from './motion';
import { formatValue, tooltipFormatter } from './format';
import type { ChartPalette } from './theme';

/** [epoch ms, value]; null value = no reading (never interpolated, never zero). */
export type Point = [number, number | null];

export interface Sample {
  t: number;
  v: number | null;
  /** 0 good, 1 stale, 2 comm fail, 3 out of range, 4 not measured. Missing is treated as bad. */
  q?: number | null;
}

/** Only good (0) readings reach the chart; everything else becomes null (a gap). */
export function samplesToPoints(samples: Sample[]): Point[] {
  return samples.map((s) => [s.t, s.q === 0 && s.v !== null && Number.isFinite(s.v) ? s.v : null]);
}

/** Add alpha to #rgb/#rrggbb/rgb()/rgba() colours; unknown formats are returned unchanged. */
export function withAlpha(color: string, alpha: number): string {
  const c = color.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c);
  if (hex) {
    const digits = hex[1] ?? '';
    const h = digits.length === 3 ? digits.replace(/./g, (x) => x + x) : digits;
    const n = parseInt(h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(c);
  return rgb ? `rgba(${rgb[1]},${rgb[2]},${rgb[3]},${alpha})` : c;
}

/** Vertical gradient from colour to transparent (area fills). */
export function verticalGradient(color: string, top = 0.28, bottom = 0.02) {
  return {
    type: 'linear' as const,
    x: 0,
    y: 0,
    x2: 0,
    y2: 1,
    colorStops: [
      { offset: 0, color: withAlpha(color, top) },
      { offset: 1, color: withAlpha(color, bottom) },
    ],
  };
}

/** Diagonal hatch decal used for no-data and in-progress regions. */
export function hatchDecal(color: string) {
  return {
    symbol: 'rect',
    symbolSize: 1,
    rotation: Math.PI / 4,
    dashArrayX: [1, 0],
    dashArrayY: [3, 4],
    color: withAlpha(color, 0.5),
  };
}

/** Runs of consecutive nulls as [startT, endT] spans (bounded by neighbouring real points). */
export function nullGaps(points: Point[]): Array<[number, number]> {
  const gaps: Array<[number, number]> = [];
  let i = 0;
  while (i < points.length) {
    if (points[i]?.[1] !== null) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < points.length && points[j + 1]?.[1] === null) j++;
    gaps.push([points[Math.max(0, i - 1)]![0], points[Math.min(points.length - 1, j + 1)]![0]]);
    i = j + 1;
  }
  return gaps;
}

export interface Limit {
  value: number;
  label: string;
  color?: string;
}

/** Dashed limit line with a rounded label tag at the right end. */
export function limitMarkLine(limits: Limit[], p: ChartPalette, unit = '') {
  return {
    silent: true,
    symbol: 'none',
    data: limits.map((l) => ({
      yAxis: l.value,
      label: {
        show: true,
        position: 'insideEndTop' as const,
        formatter: `${l.label} ${formatValue(l.value, unit, 0)}`,
        color: '#ffffff',
        backgroundColor: l.color ?? p.bad,
        borderRadius: 8,
        padding: [2, 8],
        fontSize: 11,
      },
      lineStyle: { color: l.color ?? p.bad, type: 'dashed' as const, width: 1.5 },
    })),
  };
}

function baseOption(p: ChartPalette, reducedMotion: boolean): EChartsCoreOption {
  return {
    ...animationOptions(reducedMotion),
    textStyle: { color: p.ink },
    grid: { left: 8, right: 16, top: 28, bottom: 8, containLabel: true },
  };
}

export interface LineSeriesInput {
  name: string;
  points: Point[];
  color?: string;
  /** Gradient area fill under the line. */
  area?: boolean;
}

export interface LineOptionInput {
  series: LineSeriesInput[];
  palette: ChartPalette;
  reducedMotion: boolean;
  unit?: string;
  limits?: Limit[];
  /** Hatched "no data" bands over null runs (default true). */
  markNoData?: boolean;
  legend?: boolean;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Time-axis label in site time (Asia/Karachi), whatever the browser's zone: HH:00, or "3 Dec" at site midnight. */
export function siteAxisLabel(ms: number): string {
  const p = siteParts(ms);
  const minutes = Math.floor(ms / 60_000) % 60;
  if (p.h === 0 && minutes === 0) return `${p.d} ${MONTHS[p.m]}`;
  return `${String(p.h).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/** Smooth line/area chart. smoothMonotone:'x' keeps curves inside real min/max; nulls stay gaps. */
export function buildLineOption(i: LineOptionInput): EChartsCoreOption {
  const { palette: p, unit = '' } = i;
  const series = i.series.map((s, idx) => {
    const color = s.color ?? p.series[idx % p.series.length] ?? p.brand;
    const gaps = i.markNoData === false ? [] : nullGaps(s.points);
    return {
      type: 'line' as const,
      name: s.name,
      data: s.points,
      smooth: true,
      smoothMonotone: 'x' as const,
      connectNulls: false,
      showSymbol: false,
      lineStyle: { width: 2, color },
      itemStyle: { color },
      ...(s.area ? { areaStyle: { color: verticalGradient(color) } } : {}),
      ...(idx === 0 && i.limits?.length ? { markLine: limitMarkLine(i.limits, p, unit) } : {}),
      ...(gaps.length
        ? {
            markArea: {
              silent: true,
              itemStyle: { color: withAlpha(p.nd, 0.1), decal: hatchDecal(p.nd) },
              label: { show: true, formatter: 'no data', color: p.muted, fontSize: 11 },
              data: gaps.map(([a, b]) => [{ xAxis: a }, { xAxis: b }]),
            },
          }
        : {}),
    };
  });
  return {
    ...baseOption(p, i.reducedMotion),
    legend: { show: i.legend ?? i.series.length > 1, top: 0, right: 0 },
    tooltip: { trigger: 'axis', formatter: tooltipFormatter(unit) },
    xAxis: { type: 'time', axisLabel: { formatter: (v: number) => siteAxisLabel(v) } },
    yAxis: { type: 'value', scale: false },
    series,
  };
}

export interface BarSeriesInput {
  name: string;
  values: Array<number | null>;
  color?: string;
  stack?: string;
  /** Drawn as an unstacked outline line over the bars (a reference such as a Total meter). */
  line?: boolean;
}

export interface BarOptionInput {
  categories: string[];
  series: BarSeriesInput[];
  palette: ChartPalette;
  reducedMotion: boolean;
  unit?: string;
  /** Index of the bucket still accumulating; drawn hatched. */
  inProgressIndex?: number;
  limits?: Limit[];
}

/** Stacked or compare bars; rounded tops (top-most series only when stacked), hatched in-progress bucket. */
export function buildBarOption(i: BarOptionInput): EChartsCoreOption {
  const { palette: p, unit = '' } = i;
  const lastOfStack = new Map<string, number>();
  i.series.forEach((s, idx) => s.stack && !s.line && lastOfStack.set(s.stack, idx));
  const series = i.series.map((s, idx) => {
    const color = s.color ?? p.series[idx % p.series.length] ?? p.brand;
    if (s.line) {
      return {
        type: 'line' as const,
        name: s.name,
        data: s.values,
        symbol: 'circle',
        symbolSize: 6,
        connectNulls: false,
        z: 5,
        lineStyle: { color, width: 2, type: 'dashed' as const },
        itemStyle: { color, borderColor: p.surface, borderWidth: 1 },
      };
    }
    const top = !s.stack || lastOfStack.get(s.stack) === idx;
    const radius = top ? [6, 6, 0, 0] : 0;
    const data = s.values.map((v, k) =>
      k === i.inProgressIndex
        ? {
            value: v,
            itemStyle: {
              color: withAlpha(color, 0.45),
              decal: hatchDecal(color),
              borderRadius: radius,
            },
          }
        : v,
    );
    return {
      type: 'bar' as const,
      name: s.name,
      data,
      stack: s.stack,
      barMaxWidth: 28,
      itemStyle: { color, borderRadius: radius },
      ...(idx === 0 && i.limits?.length ? { markLine: limitMarkLine(i.limits, p, unit) } : {}),
    };
  });
  return {
    ...baseOption(p, i.reducedMotion),
    legend: { show: i.series.length > 1, top: 0, right: 0 },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: tooltipFormatter(unit),
    },
    xAxis: { type: 'category', data: i.categories },
    yAxis: { type: 'value' },
    series,
  };
}

export interface HeatmapOptionInput {
  xLabels: string[];
  yLabels: string[];
  /** [xIndex, yIndex, value]; null values are omitted (empty cell, not zero). */
  cells: Array<[number, number, number | null]>;
  palette: ChartPalette;
  reducedMotion: boolean;
  unit?: string;
  min?: number;
  max?: number;
}

/** Heat map with rounded cells and a continuous VisualMap. */
export function buildHeatmapOption(i: HeatmapOptionInput): EChartsCoreOption {
  const { palette: p, unit = '' } = i;
  const vals = i.cells.map((c) => c[2]).filter((v): v is number => v !== null);
  return {
    ...baseOption(p, i.reducedMotion),
    // room under the axis labels for the horizontal colour scale
    grid: { left: 8, right: 16, top: 28, bottom: 48, containLabel: true },
    tooltip: { formatter: (a: { value: unknown[] }) => formatValue(a.value[2] as number, unit) },
    xAxis: { type: 'category', data: i.xLabels, splitArea: { show: false } },
    yAxis: { type: 'category', data: i.yLabels, splitLine: { show: false } },
    visualMap: {
      min: i.min ?? (vals.length ? Math.min(...vals) : 0),
      max: i.max ?? (vals.length ? Math.max(...vals) : 1),
      calculable: false,
      orient: 'horizontal',
      left: 'center',
      bottom: 0,
      textStyle: { color: p.muted },
      inRange: {
        color: [
          withAlpha(p.series[0] ?? p.info, 0.12),
          withAlpha(p.series[0] ?? p.info, 0.55),
          p.series[0] ?? p.info,
        ],
      },
    },
    series: [
      {
        type: 'heatmap',
        data: i.cells.filter((c) => c[2] !== null),
        itemStyle: { borderRadius: 4, borderColor: p.surface, borderWidth: 2 },
        emphasis: { itemStyle: { borderColor: p.ink } },
      },
    ],
  };
}
