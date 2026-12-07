/* eslint-disable @typescript-eslint/no-explicit-any */
import { baseOption } from './base';
import { valAxis } from './axes';
import { nf, readPresetColors, type PresetColors } from './colors';
import { axisTooltip } from './tooltip';
import type { HBarOpts, Opt } from './types';

export function hbarOption(o: HBarOpts, C: PresetColors = readPresetColors()): Opt {
  const opt = baseOption({ legend: false, ...o }, C);
  const series = o.series || [{ name: o.name || '', data: o.values as number[] }];
  opt.grid.left = 8;
  opt.grid.right = 56;
  opt.tooltip = Object.assign(opt.tooltip, axisTooltip(o.unit), { axisPointer: { type: 'none' } });
  opt.xAxis = valAxis(C, null, { nameRotate: 0, ...(o.axisMax != null ? { max: o.axisMax } : {}) });
  opt.yAxis = {
    type: 'category',
    inverse: true,
    data: o.categories,
    axisLabel: { color: '#4b5563', fontSize: 12 },
    axisLine: { lineStyle: { color: C.axis } },
    axisTick: { show: false },
  };
  opt.series = series.map((s, i) => ({
    name: s.name,
    type: 'bar',
    data: s.data.map((v: any, j: number) => ({
      value: v,
      itemStyle: { color: (o.colors && o.colors[j]) || s.color || (i ? C.series[i] : C.brand) },
    })),
    barMaxWidth: 20,
    label:
      o.labels === false
        ? { show: false }
        : {
            show: true,
            position: 'right',
            color: '#4b5563',
            fontSize: 11,
            formatter: (p: any) => nf(p.value) + (o.labelSuffix || ''),
          },
    itemStyle: { borderRadius: [0, 2, 2, 0] },
  }));
  return opt;
}
