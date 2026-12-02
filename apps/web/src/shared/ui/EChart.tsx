import * as echarts from 'echarts/core';
import { LineChart, BarChart, ScatterChart, PieChart } from 'echarts/charts';
import {
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import ReactEChartsCore from 'echarts-for-react/lib/core';
import type { EChartsCoreOption } from 'echarts/core';

echarts.use([
  LineChart,
  BarChart,
  ScatterChart,
  PieChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  CanvasRenderer,
]);

export interface EChartProps {
  option: EChartsCoreOption;
  height?: number | string;
  className?: string;
}

/**
 * Shared ECharts wrapper (tree-shaken: line, bar, grid, tooltip, legend, dataZoom).
 * Register more chart types in this file. Read colours from CSS tokens with cssColor().
 */
export function EChart({ option, height = 260, className }: EChartProps) {
  return (
    <ReactEChartsCore
      echarts={echarts}
      option={option}
      notMerge={false}
      lazyUpdate
      style={{ height, width: '100%' }}
      className={className}
    />
  );
}

/** Resolve a theme token ("power", "line", ...) to a concrete rgb() string for ECharts. */
export function cssColor(token: string, alpha = 1): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(`--${token}`).trim();
  return raw ? `rgb(${raw} / ${alpha})` : '#888';
}
