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
}
export interface HeatmapOpts extends BaseOpts {
  xLabels: string[];
  yLabels: string[];
  data: [number, number, number][];
  min?: number;
  max?: number;
}
export interface ScatterIticOpts extends BaseOpts {
  points?: { durationS: number; pct: number; name?: string; outside?: boolean }[];
}
export interface SankeyOpts extends BaseOpts {
  nodes: { name: string }[];
  links: { source: string; target: string; value: number }[];
}
