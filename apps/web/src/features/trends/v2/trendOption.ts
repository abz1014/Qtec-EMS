/* eslint-disable @typescript-eslint/no-explicit-any -- ECharts option objects are loose by nature */
import { lineOption, readPresetColors, stackedBarOption, type PresetColors } from '@/design/charts';
import { escapeHtml, fmtNum, indexSpan } from './model';

export interface TrendSeriesIn {
  name: string;
  data: Array<number | null>;
  color?: string;
  dashed?: boolean;
  area?: boolean;
  /** 1 = right axis. */
  axis?: 0 | 1;
  dp?: number;
}

export interface TrendOptionIn {
  categories: string[];
  /** Epoch ms of each category (needed for the alarm band and the zoom window). */
  times?: number[];
  series: TrendSeriesIn[];
  yName?: string;
  y2Name?: string;
  unit?: string;
  yAxis?: { min?: number; max?: number };
  /** Setpoint drawn as a dashed line across the first series. */
  mark?: { value: number; label: string } | null;
  /** Shaded alarm band, epoch ms. */
  band?: { from: number; to: number } | null;
  /** Initial zoom window, epoch ms. */
  zoom?: { from: number; to: number } | null;
  /** Show the zoom slider and wheel zoom. */
  withZoom?: boolean;
}

/** Axis tooltip of the mockup, with series names escaped (meter names are user text). */
export function tooltipFormatter(
  unit: string | undefined,
  dpOf: (i: number) => number | undefined,
) {
  return (ps: any) => {
    const list: any[] = Array.isArray(ps) ? ps : [ps];
    let s = '<b>' + escapeHtml(String(list[0].axisValueLabel ?? '')) + '</b>';
    list.forEach((p) => {
      const v = Array.isArray(p.value) ? p.value[1] : p.value;
      s +=
        '<br/>' +
        p.marker +
        ' ' +
        escapeHtml(String(p.seriesName)) +
        ': <b>' +
        escapeHtml(fmtNum(typeof v === 'number' ? v : null, dpOf(p.seriesIndex) ?? 1)) +
        '</b> ' +
        escapeHtml(unit ?? '');
    });
    return s;
  };
}

const zoomBar = [
  { type: 'inside' },
  { type: 'slider', height: 16, bottom: 6, borderColor: '#d6dbe1' },
];

/** Line trend: the mockup `line` preset plus zoom, a second axis, an alarm band and a setpoint line. */
export function trendLineOption(i: TrendOptionIn, C: PresetColors = readPresetColors()): any {
  const opt = lineOption(
    {
      categories: i.categories,
      legend: false,
      yName: i.yName,
      unit: i.unit,
      yAxis: i.yAxis,
      series: i.series.map((s) => ({
        name: s.name,
        data: s.data,
        color: s.color,
        dashed: s.dashed,
        area: s.area,
      })),
    },
    C,
  );
  opt.tooltip.formatter = tooltipFormatter(i.unit, (k) => i.series[k]?.dp);
  opt.grid.bottom = i.withZoom === false ? 28 : 56;
  if (i.withZoom !== false) {
    opt.dataZoom = zoomBar.map((z) => ({ ...z }));
    const span = i.zoom && i.times ? indexSpan(i.times, i.zoom.from, i.zoom.to) : null;
    if (span)
      opt.dataZoom.forEach((z: any) =>
        Object.assign(z, { startValue: span[0], endValue: span[1] }),
      );
  }
  if (i.y2Name) {
    opt.yAxis = [
      opt.yAxis,
      {
        type: 'value',
        name: i.y2Name,
        position: 'right',
        splitLine: { show: false },
        nameTextStyle: { color: '#6b7280' },
        axisLabel: { color: '#6b7280', fontSize: 11 },
      },
    ];
    opt.series.forEach((s: any, k: number) => {
      s.yAxisIndex = i.series[k]?.axis ? 1 : 0;
    });
    opt.grid.right = 40;
  }
  const first = opt.series[0];
  if (first && i.mark) {
    first.markLine = {
      silent: true,
      symbol: 'none',
      lineStyle: { color: C.hi, type: 'dashed' },
      label: { formatter: i.mark.label, color: C.hi, fontSize: 11, position: 'insideEndTop' },
      data: [{ yAxis: i.mark.value }],
    };
  }
  if (first && i.band && i.times) {
    const span = indexSpan(i.times, i.band.from, i.band.to);
    if (span) {
      first.markArea = {
        silent: true,
        itemStyle: { color: 'rgba(218, 90, 90, 0.10)' },
        data: [[{ xAxis: i.categories[span[0]] }, { xAxis: i.categories[span[1]] }]],
      };
    }
  }
  return opt;
}

/** Stacked bars (Energy by Meter) with the same zoom bar and escaped tooltip. */
export function trendStackedOption(
  i: Pick<TrendOptionIn, 'categories' | 'series' | 'unit' | 'yName'> & { colors: string[] },
  C: PresetColors = readPresetColors(),
): any {
  const opt = stackedBarOption(
    {
      categories: i.categories,
      legend: false,
      yName: i.yName,
      unit: i.unit,
      colors: i.colors,
      series: i.series.map((s) => ({ name: s.name, data: s.data })),
    },
    C,
  );
  opt.tooltip.formatter = tooltipFormatter(i.unit, () => 0);
  opt.dataZoom = zoomBar.map((z) => ({ ...z }));
  opt.grid.bottom = 56;
  return opt;
}
