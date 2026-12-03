import {
  buildLineOption,
  tooltipFormatter,
  withAlpha,
  type ChartPalette,
  type Limit,
  type Point,
} from '@/design/charts';
import { fmtNumber } from '@/shared/lib/format';

export interface DetailLineSeries {
  name: string;
  points: Point[];
  color?: string;
  area?: boolean;
  /** The comparison series: drawn thinner and dashed. */
  compare?: boolean;
}

export interface DetailLineInput {
  series: DetailLineSeries[];
  palette: ChartPalette;
  reducedMotion: boolean;
  unit: string;
  digits?: number;
  /** A dashed reference line (contract MDI, the 0.90 power factor target). `text` overrides the label. */
  limit?: { value: number; label: string; text?: string; color?: string } | null;
  /** Marks the highest point of the first series. */
  peak?: { ts: number; value: number } | null;
  /** Fixed y-axis bounds (power factor sits between 0.7 and 1). */
  yMin?: number | ((v: { min: number; max: number }) => number);
  yMax?: number | ((v: { min: number; max: number }) => number);
  /** Fixed spacing and label digits for the y axis. */
  yInterval?: number;
  yDigits?: number;
}

type Mutable = Record<string, unknown> & {
  series: Array<Record<string, unknown>>;
  legend: Record<string, unknown>;
  tooltip: Record<string, unknown>;
  yAxis: Record<string, unknown>;
  xAxis: { axisLabel: Record<string, unknown> };
  grid: Record<string, unknown>;
};

/** The shared line option plus what the detail needs: dashed compare line, peak marker, reference line. */
export function buildDetailLine(i: DetailLineInput): Mutable {
  const digits = i.digits ?? 1;
  const limits: Limit[] | undefined = i.limit
    ? [{ value: i.limit.value, label: i.limit.label, color: i.limit.color }]
    : undefined;
  const o = buildLineOption({
    series: i.series.map((s) => ({
      name: s.name,
      points: s.points,
      color: s.color,
      area: s.area,
    })),
    palette: i.palette,
    reducedMotion: i.reducedMotion,
    unit: i.unit,
    limits,
    legend: i.series.length > 1,
  }) as Mutable;
  o.legend.data = i.series.map((s) => s.name);
  // on a narrow screen neighbouring time labels would run together
  o.xAxis.axisLabel.hideOverlap = true;
  // room above the plot for the legend, so it never sits on a "no data" tag or the reference line label
  if (i.series.length > 1) o.grid.top = 40;
  o.tooltip.formatter = tooltipFormatter(i.unit, digits);
  i.series.forEach((s, idx) => {
    const target = o.series[idx]!;
    const present = s.points.filter((p) => p[1] !== null).length;
    // a sparse series (a week of days) shows its points; a dense one is a clean line
    target.showSymbol = present > 0 && present <= 40;
    target.symbolSize = 6;
    if (s.compare)
      target.lineStyle = {
        width: 1.5,
        type: 'dashed',
        color: s.color ?? i.palette.nd,
      };
  });
  const lim = i.limit;
  if (lim?.text) {
    const first = o.series[0]!;
    const ml = first.markLine as { data: Array<{ label: Record<string, unknown> }> };
    ml.data[0]!.label.formatter = lim.text;
  }
  if (i.yMin !== undefined) o.yAxis.min = i.yMin;
  if (i.yMax !== undefined) o.yAxis.max = i.yMax;
  else if (lim)
    // the axis must reach the reference line, or it would be drawn off the chart
    o.yAxis.max = (v: { max: number }) => Math.max(v.max, lim.value * 1.08);
  if (i.yInterval !== undefined) o.yAxis.interval = i.yInterval;
  if (i.yDigits !== undefined)
    o.yAxis.axisLabel = { formatter: (v: number) => v.toFixed(i.yDigits) };
  if (i.peak) {
    const color = i.palette.brand;
    const first = i.series[0]?.points ?? [];
    const t0 = first[0]?.[0] ?? i.peak.ts;
    const t1 = first[first.length - 1]?.[0] ?? i.peak.ts;
    const at = t1 > t0 ? (i.peak.ts - t0) / (t1 - t0) : 0.5;
    // keep the label inside the plot when the peak is at an edge
    const offset = at > 0.85 ? [-44, 0] : at < 0.1 ? [44, 0] : [0, 0];
    o.series.push({
      type: 'scatter',
      name: 'Peak',
      data: [[i.peak.ts, i.peak.value]],
      symbolSize: 11,
      itemStyle: { color, borderColor: i.palette.surface, borderWidth: 2 },
      label: {
        show: true,
        position: 'top',
        distance: 8,
        offset,
        formatter: `Peak ${fmtNumber(i.peak.value, digits)}${i.unit ? ` ${i.unit}` : ''}`,
        color: i.palette.ink,
        backgroundColor: withAlpha(i.palette.surface, 0.9),
        borderRadius: 6,
        padding: [2, 6],
        fontSize: 11,
        fontWeight: 600,
      },
      z: 5,
      silent: true,
    });
  }
  return o;
}
