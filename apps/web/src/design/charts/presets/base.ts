import { PRESET_FONT, type PresetColors } from './colors';
import type { BaseOpts, Opt } from './types';

/** Mockup `base()`: animation, font, series colours, grid, legend, tooltip frame. */
export function baseOption(o: BaseOpts, C: PresetColors): Opt {
  const legend = o.legend !== false;
  return {
    animationDuration: 300,
    textStyle: { fontFamily: PRESET_FONT, color: C.text },
    color: o.colors || C.series,
    grid: {
      left: o.yName ? 22 : 6,
      right: 14,
      top: o.top != null ? o.top : 18,
      bottom: legend ? 34 : 6,
      containLabel: true,
    },
    legend: legend
      ? {
          bottom: 2,
          left: 'center',
          icon: 'circle',
          itemWidth: 8,
          itemHeight: 8,
          itemGap: 14,
          textStyle: { fontSize: 11, color: C.text },
        }
      : { show: false },
    tooltip: {
      confine: true,
      backgroundColor: '#fff',
      borderColor: '#d5dbe6',
      textStyle: { color: '#333', fontSize: 12 },
    },
  };
}
