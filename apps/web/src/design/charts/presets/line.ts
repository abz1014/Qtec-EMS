import { baseOption } from './base';
import { catAxis, valAxis } from './axes';
import { limitMarkLine } from './cartesian';
import { readPresetColors, type PresetColors } from './colors';
import { axisTooltip } from './tooltip';
import type { LineOpts, Opt } from './types';

export function lineOption(o: LineOpts, C: PresetColors = readPresetColors()): Opt {
  const opt = baseOption(o, C);
  opt.tooltip = Object.assign(opt.tooltip, axisTooltip(o.unit), { axisPointer: { type: 'line' } });
  opt.xAxis = catAxis(o.categories, C, { boundaryGap: false, ...(o.xAxis || {}) });
  opt.yAxis = valAxis(C, o.yName, o.yAxis || {});
  opt.series = o.series.map((s, i) => {
    const col = s.color || C.series[i % C.series.length];
    return {
      name: s.name,
      type: 'line',
      data: s.data,
      showSymbol: false,
      step: s.step ? 'end' : false,
      smooth: false,
      lineStyle: { width: 1.6, color: col, type: s.dashed ? 'dashed' : 'solid' },
      itemStyle: { color: col },
      areaStyle: s.area ? { color: col, opacity: 0.12 } : undefined,
      connectNulls: false,
    };
  });
  if (o.limit) opt.series[0].markLine = limitMarkLine(o.limit, C);
  if (o.zoom) {
    opt.dataZoom = [{ type: 'inside' }, { type: 'slider', height: 14, bottom: 22 }];
    opt.grid.bottom += 20;
  }
  return opt;
}
