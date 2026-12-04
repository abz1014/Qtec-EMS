import {
  catAxis,
  valAxis,
  type BarOpts,
  type PieOpts,
  type PresetColors,
} from '@/design/charts/presets';
import type { ByDay } from './model';
import { palette } from './shared';

/**
 * Chart data of the ranking by day: stacked horizontal bars (a series per meter, days down the y axis, first
 * day on top) and a donut of the day totals. The stacked-bar preset is vertical; the axes are swapped here
 * through its axis overrides (the value axis keeps the preset's styling, the day axis is a category axis).
 */
export function byDayCharts(model: ByDay, C: PresetColors): { bars: BarOpts; donut: PieOpts } {
  const days = model.days.map((d) => d.label);
  const bars: BarOpts = {
    categories: days,
    series: model.units.map((u, i) => ({ name: u.name, data: model.per[i] ?? [] })),
    colors: palette(model.units.length, C.series),
    unit: 'kWh',
    legend: true,
    xAxis: { ...valAxis(C, 'Energy (kWh)', { nameGap: 26, nameRotate: 0 }), data: undefined },
    yAxis: {
      ...catAxis(days, C, { inverse: true, axisLabel: { color: '#4b5563', fontSize: 11 } }),
      splitLine: { show: false },
    },
  };
  const withTotal = model.days.filter((d) => d.total !== null);
  const donut: PieOpts = {
    data: withTotal.map((d) => ({ name: d.label, value: d.total as number })),
    unit: 'kWh',
    colors: palette(model.days.length, C.series),
    legend: false,
    labels: withTotal.length <= 10,
  };
  return { bars, donut };
}
