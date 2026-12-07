/* eslint-disable @typescript-eslint/no-explicit-any */
import { baseOption } from './base';
import { esc, nf, readPresetColors, type PresetColors } from './colors';
import type { Opt, PieOpts } from './types';

function pieLike(o: PieOpts, donut: boolean, C: PresetColors): Opt {
  const opt = baseOption(o, C);
  opt.grid = undefined;
  opt.tooltip = {
    trigger: 'item',
    confine: true,
    formatter: (p: any) =>
      p.marker +
      ' ' +
      esc(p.name) +
      ': <b>' +
      nf(p.value) +
      '</b> ' +
      esc(o.unit || '') +
      ' (' +
      p.percent +
      '%)',
  };
  opt.series = [
    {
      type: 'pie',
      radius: donut ? ['50%', '72%'] : ['0%', '70%'],
      center: ['50%', '46%'],
      data: o.data,
      startAngle: 90,
      avoidLabelOverlap: true,
      itemStyle: { borderColor: '#fff', borderWidth: 1.5 },
      label: { show: o.labels !== false, formatter: '{d}%', color: C.text, fontSize: 11 },
      labelLine: { length: 8, length2: 6 },
    },
  ];
  if (donut && o.center) {
    opt.graphic = [
      {
        type: 'text',
        left: 'center',
        top: '38%',
        style: {
          text: o.center.value,
          fontSize: 20,
          fontWeight: 600,
          fill: '#374151',
          textAlign: 'center',
        },
      },
      {
        type: 'text',
        left: 'center',
        top: '48%',
        style: { text: o.center.label || '', fontSize: 11, fill: C.text, textAlign: 'center' },
      },
    ];
  }
  return opt;
}

export const pieOption = (o: PieOpts, C: PresetColors = readPresetColors()): Opt =>
  pieLike(o, false, C);
export const donutOption = (o: PieOpts, C: PresetColors = readPresetColors()): Opt =>
  pieLike(o, true, C);
