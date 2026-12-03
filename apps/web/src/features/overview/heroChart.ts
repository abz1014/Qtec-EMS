import { withAlpha, type buildLineOption, type ChartPalette } from '@/design/charts';

type EChartsCoreOption = ReturnType<typeof buildLineOption>;
import type { HistoryPoint } from '@/shared/live/store';

/** Hero "Site load" area chart: series-1 line with a soft vertical gradient fill. */
export function buildSiteLoadOption(history: HistoryPoint[], p: ChartPalette): EChartsCoreOption {
  const color = p.series[0] ?? p.brand;
  return {
    animation: false,
    grid: { left: 0, right: 0, top: 8, bottom: 0 },
    tooltip: {
      trigger: 'axis',
      backgroundColor: p.surface,
      borderColor: p.hairline,
      textStyle: { color: p.ink },
      valueFormatter: (v: number) => `${v.toFixed(1)} kW`,
    },
    xAxis: { type: 'time', show: false },
    yAxis: {
      type: 'value',
      show: false,
      scale: true,
      min: (v: { min: number; max: number }) =>
        // floor the padding at 10 % of the peak so near-flat real data is not blown up into a cliff
        Math.max(0, v.min - Math.max((v.max - v.min) * 0.8, v.max * 0.1)),
    },
    series: [
      {
        type: 'line',
        data: history.map((h) => [h.t, h.v]),
        showSymbol: false,
        smooth: 0.3,
        lineStyle: { width: 2.5, color },
        itemStyle: { color },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: withAlpha(color, 0.35) },
              { offset: 1, color: withAlpha(color, 0.02) },
            ],
          },
        },
      },
    ],
  };
}
