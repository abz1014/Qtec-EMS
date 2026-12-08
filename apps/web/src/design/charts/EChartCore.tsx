/** The only module that imports echarts. Loaded lazily by EChart.tsx into its own chunk. */
import * as echarts from 'echarts/core';
import {
  LineChart,
  BarChart,
  ScatterChart,
  PieChart,
  HeatmapChart,
  CustomChart,
} from 'echarts/charts';
import {
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  VisualMapComponent,
  MarkLineComponent,
  MarkAreaComponent,
  MarkPointComponent,
  AriaComponent,
  TitleComponent,
} from 'echarts/components';
import { LegacyGridContainLabel } from 'echarts/features';
import { CanvasRenderer } from 'echarts/renderers';
import ReactEChartsCore from 'echarts-for-react/lib/core';
import type { EChartsCoreOption } from 'echarts/core';

echarts.use([
  LineChart,
  BarChart,
  ScatterChart,
  PieChart,
  HeatmapChart,
  CustomChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  VisualMapComponent,
  MarkLineComponent,
  MarkAreaComponent,
  MarkPointComponent,
  AriaComponent,
  TitleComponent,
  LegacyGridContainLabel,
  CanvasRenderer,
]);

export interface EChartCoreProps {
  option: EChartsCoreOption;
  theme: object;
  height: number | string;
  className?: string;
  onEvents?: Record<string, (params: unknown) => void>;
}

export default function EChartCore({
  option,
  theme,
  height,
  className,
  onEvents,
}: EChartCoreProps) {
  return (
    <ReactEChartsCore
      echarts={echarts}
      option={option}
      theme={theme}
      notMerge={false}
      lazyUpdate
      style={{ height, width: '100%' }}
      className={className}
      {...(onEvents ? { onEvents } : {})}
    />
  );
}
