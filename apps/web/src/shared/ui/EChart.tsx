// Adapter: the chart wrapper now lives in design/charts (EChart v2). Kept so existing imports compile.
export { EChart, type EChartProps } from '@/design/charts/EChart';

/** Resolve a theme token ("power", "line", ...) to a concrete rgb() string for ECharts. */
export function cssColor(token: string, alpha = 1): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(`--${token}`).trim();
  return raw ? `rgb(${raw} / ${alpha})` : '#888';
}
