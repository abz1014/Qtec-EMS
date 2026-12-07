import { baseOption } from './base';
import { catAxis, valAxis } from './axes';
import { barSeries } from './cartesian';
import { readPresetColors, type PresetColors } from './colors';
import { axisTooltip } from './tooltip';
import type { LineOverlayBarOpts, Opt } from './types';

export function lineOverlayBarOption(
  o: LineOverlayBarOpts,
  C: PresetColors = readPresetColors(),
): Opt {
  const opt = baseOption(o, C);
  opt.tooltip = Object.assign(opt.tooltip, axisTooltip(o.unit));
  opt.xAxis = catAxis(o.categories, C, {});
  opt.yAxis = [valAxis(C, o.yName, {})];
  const dual = !!o.y2Name;
  if (dual) {
    opt.yAxis.push(
      valAxis(C, o.y2Name, {
        splitLine: { show: false },
        position: 'right',
        ...(o.y2Axis?.min != null ? { min: o.y2Axis.min } : {}),
        ...(o.y2Axis?.max != null ? { max: o.y2Axis.max } : {}),
        ...(o.y2Axis?.interval != null ? { interval: o.y2Axis.interval } : {}),
      }),
    );
    opt.grid.right = 40;
  }
  const b = barSeries({ series: o.bars, colors: o.colors }, C, false);
  const l = (o.lines || []).map((s, i) => {
    const col = s.color || C.series[(i + 2) % C.series.length];
    return {
      name: s.name,
      type: 'line',
      yAxisIndex: dual ? 1 : 0,
      data: s.data,
      showSymbol: false,
      lineStyle: { width: 2, color: col, type: s.dashed ? 'dashed' : 'solid' },
      itemStyle: { color: col },
    };
  });
  opt.series = b.concat(l);
  return opt;
}
