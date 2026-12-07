/* eslint-disable @typescript-eslint/no-explicit-any */
import { esc, nf } from './colors';
import type { Opt } from './types';

/** Mockup `tip()`: axis tooltip with shadow pointer and bold values. */
export function axisTooltip(unit?: string): Opt {
  return {
    trigger: 'axis',
    axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(0,0,0,0.04)' } },
    formatter: (ps: any) => {
      const list: any[] = Array.isArray(ps) ? ps : [ps];
      let s = '<b>' + esc(list[0].axisValueLabel) + '</b>';
      list.forEach((p) => {
        s +=
          '<br/>' +
          p.marker +
          ' ' +
          esc(p.seriesName) +
          ': <b>' +
          nf(Array.isArray(p.value) ? p.value[1] : p.value) +
          '</b> ' +
          esc(unit || '');
      });
      return s;
    },
  };
}
