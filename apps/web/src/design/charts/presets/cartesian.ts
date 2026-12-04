import { baseOption } from './base';
import { catAxis, valAxis } from './axes';
import { readPresetColors, type PresetColors } from './colors';
import { axisTooltip } from './tooltip';
import type { BarOpts, BarSeriesIn, LimitOpt, Opt } from './types';

export function barSeries(
  o: { series: BarSeriesIn[]; colors?: string[] },
  C: PresetColors,
  stack: boolean,
): Opt[] {
  const n = (o.series || []).length;
  const pair = n === 2 && !stack && !o.colors;
  return o.series.map((s, i) => {
    const pal = o.colors || C.series;
    const col = s.color || (pair ? (i === 0 ? C.light : C.dark) : pal[i % pal.length]);
    return {
      name: s.name,
      type: 'bar',
      stack: stack ? 'a' : undefined,
      data: s.data,
      itemStyle: { color: col, borderRadius: stack ? 0 : [2, 2, 0, 0] },
      barMaxWidth: 26,
      barGap: '4%',
      barCategoryGap: '30%',
      emphasis: { focus: 'series' },
    };
  });
}

export function limitMarkLine(limit: LimitOpt, C: PresetColors): Opt {
  return {
    silent: true,
    symbol: 'none',
    lineStyle: { color: C.hi, type: 'dashed' },
    label: { formatter: limit.label || '', color: C.hi, fontSize: 11, position: 'insideStartTop' },
    data: [{ yAxis: limit.value }],
  };
}

function cartesian(o: BarOpts, stack: boolean, C: PresetColors): Opt {
  const opt = baseOption(o, C);
  opt.tooltip = Object.assign(opt.tooltip, axisTooltip(o.unit));
  opt.xAxis = catAxis(o.categories, C, o.xAxis || {});
  opt.yAxis = valAxis(C, o.yName, o.yAxis || {});
  opt.series = barSeries(o, C, stack);
  if (o.limit) opt.series[0].markLine = limitMarkLine(o.limit, C);
  return opt;
}

/** bar / groupedBar: with exactly two series the first is the lighter (previous) shade, the second the darker (current). */
export const barOption = (o: BarOpts, C: PresetColors = readPresetColors()): Opt =>
  cartesian(o, false, C);
export const groupedBarOption = barOption;
export const stackedBarOption = (o: BarOpts, C: PresetColors = readPresetColors()): Opt =>
  cartesian(o, true, C);
