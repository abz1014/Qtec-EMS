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
    /** Overrides deep-merged over the preset's option (e.g. `{ series: ... }` is replaced, `{ grid: { top: 4 } }` merges). */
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
