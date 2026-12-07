import { lazy, Suspense } from 'react';
import type { PresetDataMap, PresetName } from './registry';

const PresetChartCore = lazy(() => import('./PresetChartCore'));

export type PresetChartProps<K extends PresetName = PresetName> = {
  [P in K]: {
    preset: P;
    data: PresetDataMap[P];
    height?: number | string;
    className?: string;
    ariaLabel?: string;
    /**
     * Overrides deep-merged over the preset's option: objects merge (`{ grid: { top: 4 } }`), arrays merge by index
     * over the preset's items (`{ series: [{ barMaxWidth: 12 }] }`; items beyond the preset's are ignored), other
     * values are replaced. Compared by value, so an inline literal does not redraw the chart each render.
     */
    option?: Record<string, unknown>;
  };
}[K];

/** Renders a mockup-exact chart preset. ECharts and the modules the preset needs load lazily. */
export function PresetChart(props: PresetChartProps) {
  const { height = 260, className } = props;
  return (
    <Suspense fallback={<div className={className} style={{ height }} aria-busy="true" />}>
      <PresetChartCore {...props} />
    </Suspense>
  );
}
