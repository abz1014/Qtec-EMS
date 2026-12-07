/* eslint-disable @typescript-eslint/no-explicit-any */
import { baseOption } from './base';
import { esc, nf, readPresetColors, type PresetColors } from './colors';
import type { Opt, SankeyOpts } from './types';

export function sankeyOption(o: SankeyOpts, C: PresetColors = readPresetColors()): Opt {
  const opt = baseOption({ legend: false, ...o }, C);
  opt.grid = undefined;
  opt.tooltip = {
    trigger: 'item',
    confine: true,
    formatter: (p: any) =>
      p.dataType === 'edge'
        ? esc(p.data.source) +
          ' → ' +
          esc(p.data.target) +
          ': <b>' +
          nf(p.value) +
          '</b> ' +
          esc(o.unit || '')
        : esc(p.name) + ': <b>' + nf(p.value) + '</b> ' + esc(o.unit || ''),
  };
  opt.series = [
    {
      type: 'sankey',
      left: 8,
      right: 90,
      top: 8,
      bottom: 8,
      nodeAlign: 'left',
      nodeWidth: 14,
      nodeGap: 10,
      data: o.nodes,
      links: o.links,
      emphasis: { focus: 'adjacency' },
      lineStyle: { color: 'gradient', opacity: 0.35, curveness: 0.5 },
      label: {
        color: '#374151',
        fontSize: 11,
        ...(o.valueLabels
          ? { formatter: (p: any) => p.name + ' ' + nf(p.value) + (o.unit ? ' ' + o.unit : '') }
          : {}),
      },
    },
  ];
  return opt;
}
