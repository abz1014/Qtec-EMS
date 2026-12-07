/* eslint-disable @typescript-eslint/no-explicit-any */
import { baseOption } from './base';
import { esc, nf, readPresetColors, type PresetColors } from './colors';
import type { HeatmapOpts, Opt } from './types';

export function heatmapOption(o: HeatmapOpts, C: PresetColors = readPresetColors()): Opt {
  const opt = baseOption({ legend: false, ...o }, C);
  const vals = o.data.map((d) => d[2]);
  opt.grid = { left: 8, right: 14, top: 8, bottom: 38, containLabel: true };
  opt.tooltip = {
    confine: true,
    formatter: (p: any) =>
      esc(o.xLabels[p.value[0]]) +
      ' / ' +
      esc(o.yLabels[p.value[1]]) +
      ': <b>' +
      nf(p.value[2]) +
      '</b> ' +
      esc(o.unit || ''),
  };
  opt.xAxis = {
    type: 'category',
    data: o.xLabels,
    splitArea: { show: false },
    axisLabel: { color: C.text, fontSize: 10 },
    axisLine: { show: false },
    axisTick: { show: false },
  };
  opt.yAxis = {
    type: 'category',
    data: o.yLabels,
    inverse: true,
    axisLabel: { color: C.text, fontSize: 10 },
    axisLine: { show: false },
    axisTick: { show: false },
  };
  opt.visualMap = {
    min: o.min != null ? o.min : Math.min(...vals),
    max: o.max != null ? o.max : Math.max(...vals),
    ...(o.scale === 'hidden' ? { show: false } : {}),
    ...(o.scaleText ? { text: o.scaleText } : {}),
    calculable: false,
    orient: 'horizontal',
    left: 'center',
    bottom: 0,
    itemWidth: 10,
    itemHeight: 120,
    textStyle: { color: C.text, fontSize: 10 },
    inRange: { color: o.colors || ['#eaf6ec', '#a9d8b3', '#2E9E48', '#14532d'] },
  };
  opt.series = [
    {
      type: 'heatmap',
      data: o.data,
      itemStyle: { borderColor: '#fff', borderWidth: 1 },
      emphasis: { itemStyle: { borderColor: '#333', borderWidth: 1 } },
    },
  ];
  return opt;
}
