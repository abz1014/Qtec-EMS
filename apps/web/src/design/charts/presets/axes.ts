import type { PresetColors } from './colors';
import type { Opt } from './types';

export function valAxis(C: PresetColors, name: string | null | undefined, extra?: Opt): Opt {
  return {
    type: 'value',
    name,
    nameLocation: 'middle',
    nameGap: 46,
    nameRotate: 90,
    nameTextStyle: { color: C.text, fontSize: 11 },
    axisLabel: { color: C.text, fontSize: 11, formatter: (v: number) => v.toLocaleString('en-US') },
    splitLine: { lineStyle: { color: C.grid } },
    axisLine: { show: false },
    axisTick: { show: false },
    ...extra,
  };
}

export function catAxis(cats: string[], C: PresetColors, extra?: Opt): Opt {
  return {
    type: 'category',
    data: cats,
    axisLabel: { color: C.text, fontSize: 11 },
    axisLine: { lineStyle: { color: C.axis } },
    axisTick: { show: false },
    ...extra,
  };
}
