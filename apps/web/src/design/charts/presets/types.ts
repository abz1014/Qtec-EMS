/* eslint-disable @typescript-eslint/no-explicit-any -- ECharts option objects are loose by nature */
export type Opt = Record<string, any>;

export interface BaseOpts {
  legend?: boolean;
  colors?: string[];
  top?: number;
  yName?: string;
  unit?: string;
}
export interface LimitOpt {
  value: number;
  label?: string;
}
export interface BarSeriesIn {
  name: string;
  data: any[];
  color?: string;
}
export interface BarOpts extends BaseOpts {
  categories: string[];
  series: BarSeriesIn[];
  xAxis?: Opt;
  yAxis?: Opt;
  limit?: LimitOpt;
}
export interface HBarOpts extends BaseOpts {
  categories: string[];
  values?: number[];
  series?: BarSeriesIn[];
  name?: string;
  labels?: boolean;
  /** Fixed upper end of the value axis (e.g. 100 for percentages). */
  axisMax?: number;
  /** Text after each bar label, e.g. '%'. */
  labelSuffix?: string;
}
export interface PieOpts extends BaseOpts {
  data: { name: string; value: number }[];
  labels?: boolean;
  center?: { label?: string; value: string };
}
export interface LineSeriesIn {
  name: string;
  data: any[];
  color?: string;
  area?: boolean;
  dashed?: boolean;
  step?: boolean;
}
export interface LineOpts extends BaseOpts {
  categories: string[];
  series: LineSeriesIn[];
  xAxis?: Opt;
  yAxis?: Opt;
  limit?: LimitOpt;
  zoom?: boolean;
}
export interface LineOverlayBarOpts extends BaseOpts {
  categories: string[];
  bars: BarSeriesIn[];
  lines?: LineSeriesIn[];
  y2Name?: string;
  /** Range and step of the right-hand axis (e.g. a 0-100 % power factor line). */
  y2Axis?: { min?: number; max?: number; interval?: number };
}
export interface HeatmapOpts extends BaseOpts {
  xLabels: string[];
  yLabels: string[];
  data: [number, number, number][];
  min?: number;
  max?: number;
  /** The colour scale: 'bar' (default, ECharts visual map), or 'hidden' when the page draws its own. */
  scale?: 'bar' | 'hidden';
  /** End labels of the colour scale, [high, low] as ECharts `text`. */
  scaleText?: [string, string];
}
export interface ScatterIticOpts extends BaseOpts {
  points?: { durationS: number; pct: number; name?: string; outside?: boolean }[];
}
export interface SankeyOpts extends BaseOpts {
  /** `value` sets a node's own size when it is bigger than its links (echarts takes the larger of the two). */
  nodes: { name: string; value?: number }[];
  links: { source: string; target: string; value: number }[];
  /** Node labels read `name value unit`. */
  valueLabels?: boolean;
}
