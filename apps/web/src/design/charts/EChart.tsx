import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import type { EChartsCoreOption } from 'echarts/core';
import { buildEChartsTheme, buildPalette, observeTheme } from './theme';

// echarts lives in its own lazy chunk; nothing else may import it.
const EChartCore = lazy(() => import('./EChartCore'));

export interface EChartProps {
  option: EChartsCoreOption;
  height?: number | string;
  className?: string;
  /** ECharts events by name (for example `click`). */
  onEvents?: Record<string, (params: unknown) => void>;
}

/** EChart v2: lazy-loaded, themed from CSS variables, re-themed when <html data-theme> changes. */
export function EChart({ option, height = 260, className, onEvents }: EChartProps) {
  const [rev, setRev] = useState(0);
  useEffect(() => observeTheme(() => setRev((n) => n + 1)), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- rev forces a re-read of CSS variables
  const theme = useMemo(() => buildEChartsTheme(buildPalette()), [rev]);
  return (
    <Suspense fallback={<div className={className} style={{ height }} aria-busy="true" />}>
      <EChartCore
        option={option}
        theme={theme}
        height={height}
        className={className}
        {...(onEvents ? { onEvents } : {})}
      />
    </Suspense>
  );
}
