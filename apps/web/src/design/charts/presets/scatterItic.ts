/* eslint-disable @typescript-eslint/no-explicit-any */
import { baseOption } from './base';
import { esc, nf, readPresetColors, type PresetColors } from './colors';
import type { Opt, ScatterIticOpts } from './types';

export const ITIC_UPPER: [number, number][] = [
  [1e-4, 500],
  [1e-3, 200],
  [3e-3, 140],
  [3e-3, 120],
  [0.5, 120],
  [0.5, 110],
  [100, 110],
];
export const ITIC_LOWER: [number, number][] = [
  [0.02, 0],
  [0.02, 70],
  [0.5, 70],
  [0.5, 80],
  [10, 80],
  [10, 90],
  [100, 90],
];

export function scatterIticOption(o: ScatterIticOpts, C: PresetColors = readPresetColors()): Opt {
  const opt = baseOption({ legend: false, ...o }, C);
  opt.grid = { left: 8, right: 20, top: 14, bottom: 44, containLabel: true };
  opt.tooltip = {
    confine: true,
    formatter: (p: any) =>
      p.seriesName === 'Events'
        ? esc(p.data.name || 'Voltage event') +
          '<br/>Duration: <b>' +
          nf(p.value[0]) +
          ' s</b><br/>Magnitude: <b>' +
          nf(p.value[1]) +
          ' %</b>'
        : '',
  };
  opt.xAxis = {
    type: 'log',
    min: 1e-4,
    max: 100,
    name: 'Duration (s)',
    nameLocation: 'middle',
    nameGap: 26,
    nameTextStyle: { color: '#374151', fontWeight: 600, fontSize: 11 },
    axisLabel: { color: C.text, fontSize: 10, formatter: (v: number) => String(v) },
    splitLine: { lineStyle: { color: C.grid } },
    axisLine: { lineStyle: { color: C.brand } },
  };
  opt.yAxis = {
    type: 'value',
    min: 0,
    max: 500,
    interval: 100,
    name: 'Magnitude (% nominal)',
    nameLocation: 'middle',
    nameGap: 38,
    nameRotate: 90,
    nameTextStyle: { color: '#374151', fontWeight: 600, fontSize: 11 },
    axisLabel: { color: C.text, fontSize: 10 },
    splitLine: { lineStyle: { color: C.grid } },
    axisLine: { show: true, lineStyle: { color: C.brand } },
  };
  const line = {
    type: 'line',
    showSymbol: false,
    silent: true,
    lineStyle: { color: '#6b7280', width: 1.4 },
    z: 1,
  };
  opt.series = [
    { name: 'ITIC upper', data: ITIC_UPPER, areaStyle: { color: 'rgba(46,158,72,0.06)' }, ...line },
    { name: 'ITIC lower', data: ITIC_LOWER, ...line },
    {
      name: 'Events',
      type: 'scatter',
      symbol: 'rect',
      symbolSize: 7,
      z: 3,
      data: (o.points || []).map((p) => ({
        value: [p.durationS, p.pct],
        name: p.name,
        itemStyle: { color: p.outside ? C.hi : C.dark },
      })),
    },
  ];
  return opt;
}
