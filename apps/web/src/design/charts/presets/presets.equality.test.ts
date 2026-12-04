/* eslint-disable @typescript-eslint/no-explicit-any */
// Option-equality gate: the TS presets must emit exactly the ECharts options of the approved mockup's charts.js.
// The mockup snapshot (tools/redesign/mockup-snapshot, read only) is evaluated in jsdom with a stub echarts.init.
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import * as P from './index';

const SNAP = path.resolve(__dirname, '../../../../../../tools/redesign/mockup-snapshot/js/core');
type Fn = (...a: any[]) => unknown;
let captured: any = null;
let EMS: any;

beforeAll(() => {
  const w = window as any;
  w.echarts = {
    getInstanceByDom: () => null,
    init: () => ({
      setOption: (o: any) => {
        captured = o;
      },
      resize: () => undefined,
      dispose: () => undefined,
    }),
  };
  document.documentElement.style.setProperty('--brand', '#41934A');
  document.documentElement.style.setProperty('--brand-dark', '#377D3F');
  document.documentElement.style.setProperty('--brand-light', '#B3D4B7');
  for (const f of ['util.js', 'charts.js']) {
    const code = fs.readFileSync(path.join(SNAP, f), 'utf8');
    new Function('window', 'document', 'getComputedStyle', 'ResizeObserver', code)(
      window,
      document,
      getComputedStyle,
      undefined,
    );
  }
  EMS = w.EMS;
});

function mock(kind: string, o: any): any {
  captured = null;
  EMS.chart[kind](document.createElement('div'), o);
  return captured;
}

const P1 = {
  value: 1234.567,
  name: 'N',
  marker: '[m]',
  percent: 12.3,
  seriesName: 'S',
  data: { name: 'N', source: 'A', target: 'B' },
  dataType: 'node',
  axisValueLabel: 'Mon',
};
const P2 = {
  ...P1,
  value: [1, 2.5, 3.5],
  seriesName: 'Events',
  dataType: 'edge',
  data: { name: undefined, source: 'A', target: 'B' },
};
const P3 = { ...P1, value: 0.5, data: { name: 'Ev' } };
const SAMPLES: any[][] = [
  [0],
  [5.5],
  [1234.5],
  [100000],
  [-3],
  [P1],
  [P2],
  [P3],
  [[P1, { ...P1, seriesName: 'T', value: [0, 7.123] }]],
  [{ ...P1, value: null }],
];

function strip(v: any, fns: Record<string, Fn>, p = ''): any {
  if (typeof v === 'function') {
    fns[p] = v;
    return '[fn]';
  }
  if (Array.isArray(v)) return v.map((x, i) => strip(x, fns, p + '[' + i + ']'));
  if (v && typeof v === 'object') {
    const out: any = {};
    for (const k of Object.keys(v)) if (v[k] !== undefined) out[k] = strip(v[k], fns, p + '.' + k);
    return out;
  }
  return v;
}
function call(f: Fn, args: any[]): string {
  try {
    return String(f(...args));
  } catch (e) {
    return 'throws:' + (e as Error).constructor.name;
  }
}
function expectEqual(ts: any, mk: any): number {
  const fa: Record<string, Fn> = {};
  const fb: Record<string, Fn> = {};
  expect(strip(ts, fa)).toEqual(strip(mk, fb));
  expect(Object.keys(fa).sort()).toEqual(Object.keys(fb).sort());
  for (const k of Object.keys(fa))
    for (const s of SAMPLES) expect(call(fa[k]!, s), k).toBe(call(fb[k]!, s));
  return Object.keys(fa).length;
}

const cats = ['Mon', 'Tue', 'Wed'];
const S2 = [
  { name: 'Previous', data: [1, 2, 3] },
  { name: 'Current', data: [2, 3, 4.5] },
];
const S3 = [
  { name: 'A', data: [1, 2, 3] },
  { name: 'B', data: [2, 3, 4] },
  { name: 'C', data: [3, 3, 3], color: '#123456' },
];

describe('preset option equality vs mockup charts.js', () => {
  it('colors match EMS.colors()', () => {
    expect(P.readPresetColors()).toEqual(EMS.colors());
  });
  it('nf matches', () => {
    expect(P.nf(null)).toBe('-');
    expect(P.nf(3.14159)).toBe('3.14');
    expect(P.nf(12345.6)).toBe('12,346');
  });

  const cases: [string, string, (o: any) => any, any][] = [
    [
      'bar pair + limit + yName',
      'bar',
      P.barOption,
      {
        categories: cats,
        series: S2,
        yName: 'kWh',
        unit: 'kWh',
        limit: { value: 3, label: 'Limit' },
      },
    ],
    [
      'bar 3 series no legend',
      'bar',
      P.barOption,
      { categories: cats, series: S3, legend: false, top: 4 },
    ],
    [
      'bar colours override',
      'bar',
      P.barOption,
      {
        categories: cats,
        series: S2,
        colors: ['#111111', '#222222'],
        xAxis: { axisLabel: { rotate: 30 } },
        yAxis: { max: 10 },
      },
    ],
    ['groupedBar', 'groupedBar', P.groupedBarOption, { categories: cats, series: S2, unit: 'kW' }],
    [
      'stackedBar',
      'stackedBar',
      P.stackedBarOption,
      { categories: cats, series: S3, yName: 'kWh', unit: 'kWh' },
    ],
    [
      'hbar values',
      'hbar',
      P.hbarOption,
      { categories: ['A', 'B', 'C'], values: [10, 5.5, 1234], unit: 'kWh', name: 'Load' },
    ],
    [
      'hbar series colours no labels',
      'hbar',
      P.hbarOption,
      {
        categories: ['A', 'B'],
        series: [
          { name: 'x', data: [1, 2] },
          { name: 'y', data: [3, 4], color: '#abcdef' },
        ],
        colors: ['#010101'],
        labels: false,
      },
    ],
    [
      'pie',
      'pie',
      P.pieOption,
      {
        data: [
          { name: 'A', value: 10 },
          { name: 'B', value: 5 },
        ],
        unit: 'kWh',
      },
    ],
    [
      'donut center',
      'donut',
      P.donutOption,
      {
        data: [
          { name: 'A', value: 10 },
          { name: 'B', value: 5 },
        ],
        unit: '%',
        labels: false,
        center: { label: 'Total', value: '15' },
      },
    ],
    [
      'line full',
      'line',
      P.lineOption,
      {
        categories: cats,
        series: [
          { name: 'A', data: [1, null, 3], area: true },
          { name: 'B', data: [2, 3, 4], dashed: true, step: true, color: '#654321' },
        ],
        yName: 'kW',
        unit: 'kW',
        limit: { value: 3.5, label: 'Max' },
        zoom: true,
      },
    ],
    [
      'line plain',
      'line',
      P.lineOption,
      {
        categories: cats,
        series: [{ name: 'A', data: [1, 2, 3] }],
        legend: false,
        xAxis: { boundaryGap: true },
      },
    ],
    [
      'lineOverlayBar dual',
      'lineOverlayBar',
      P.lineOverlayBarOption,
      {
        categories: cats,
        bars: S2,
        lines: [
          { name: 'L', data: [1, 2, 3] },
          { name: 'M', data: [3, 2, 1], dashed: true, color: '#999999' },
        ],
        yName: 'kWh',
        y2Name: 'PF',
        unit: 'kWh',
      },
    ],
    [
      'lineOverlayBar single',
      'lineOverlayBar',
      P.lineOverlayBarOption,
      {
        categories: cats,
        bars: [{ name: 'B', data: [1, 2, 3] }],
        lines: [{ name: 'L', data: [1, 2, 3] }],
        colors: ['#ff0000'],
      },
    ],
    [
      'lineOverlayBar no lines',
      'lineOverlayBar',
      P.lineOverlayBarOption,
      { categories: cats, bars: S2 },
    ],
    [
      'heatmap auto range',
      'heatmap',
      P.heatmapOption,
      {
        xLabels: ['0', '1'],
        yLabels: ['Mon', 'Tue'],
        data: [
          [0, 0, 1],
          [1, 0, 5],
          [0, 1, 9.5],
          [1, 1, 3],
        ],
        unit: 'kW',
      },
    ],
    [
      'heatmap explicit',
      'heatmap',
      P.heatmapOption,
      {
        xLabels: ['0', '1'],
        yLabels: ['Mon'],
        data: [
          [0, 0, 1],
          [1, 0, 5],
        ],
        min: 0,
        max: 10,
        colors: ['#fff', '#000'],
      },
    ],
    [
      'scatterItic',
      'scatterItic',
      P.scatterIticOption,
      {
        points: [
          { durationS: 0.1, pct: 60, name: 'Sag', outside: true },
          { durationS: 1, pct: 100 },
        ],
      },
    ],
    ['scatterItic empty', 'scatterItic', P.scatterIticOption, {}],
    [
      'sankey',
      'sankey',
      P.sankeyOption,
      {
        nodes: [{ name: 'Grid' }, { name: 'Load' }],
        links: [{ source: 'Grid', target: 'Load', value: 12.5 }],
        unit: 'kWh',
      },
    ],
  ];
  for (const [label, kind, fn, o] of cases) {
    it(label, () => {
      const n = expectEqual(fn(structuredClone(o)), mock(kind, structuredClone(o)));
      expect(n).toBeGreaterThanOrEqual(0);
    });
  }
});
