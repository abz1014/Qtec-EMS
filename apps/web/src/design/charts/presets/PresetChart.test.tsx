import { render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const inst = { setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() };
const used: unknown[] = [];
// modules registered at the moment echarts.init ran (an instance copies its stages when created)
let usedAtInit: unknown[] = [];
const init = vi.fn(() => {
  usedAtInit = [...used];
  return inst;
});
vi.mock('echarts/core', () => ({
  init: (...a: unknown[]) => (init as (...x: unknown[]) => unknown)(...a),
  use: (m: unknown) => used.push(m),
}));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: 'canvas' }));
vi.mock('echarts/features', () => ({ LegacyGridContainLabel: 'lgcl' }));
vi.mock('echarts/components', () => ({
  GridComponent: 'grid',
  TooltipComponent: 'tip',
  LegendComponent: 'legend',
  VisualMapComponent: 'visualMap',
  DataZoomComponent: 'dataZoom',
  MarkLineComponent: 'markLine',
}));
vi.mock('echarts/charts', () => ({
  BarChart: 'bar',
  LineChart: 'line',
  PieChart: 'pie',
  HeatmapChart: 'heatmap',
  ScatterChart: 'scatter',
  SankeyChart: 'sankey',
}));

import { PresetChart, PRESET_BUILDERS, type PresetName } from './index';

let roCallback: (() => void) | undefined;
class FakeRO {
  constructor(cb: () => void) {
    roCallback = cb;
  }
  observe() {
    /* noop */
  }
  disconnect() {
    /* noop */
  }
}

const DATA: { [K in PresetName]: Parameters<(typeof PRESET_BUILDERS)[K]>[0] } = {
  bar: { categories: ['a'], series: [{ name: 's', data: [1] }] },
  groupedBar: {
    categories: ['a'],
    series: [
      { name: 'p', data: [1] },
      { name: 'c', data: [2] },
    ],
  },
  stackedBar: { categories: ['a'], series: [{ name: 's', data: [1] }] },
  hbar: { categories: ['a'], values: [1] },
  pie: { data: [{ name: 'a', value: 1 }] },
  donut: { data: [{ name: 'a', value: 1 }], center: { value: '1' } },
  line: { categories: ['a'], series: [{ name: 's', data: [1] }] },
  lineOverlayBar: {
    categories: ['a'],
    bars: [{ name: 'b', data: [1] }],
    lines: [{ name: 'l', data: [1] }],
  },
  heatmap: { xLabels: ['a'], yLabels: ['b'], data: [[0, 0, 1]] },
  scatterItic: { points: [{ durationS: 1, pct: 100 }] },
  sankey: {
    nodes: [{ name: 'a' }, { name: 'b' }],
    links: [{ source: 'a', target: 'b', value: 1 }],
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', FakeRO);
});
afterEach(() => vi.unstubAllGlobals());

describe('PresetChart', () => {
  // first on purpose: the loaded-module cache is module-level, so this must run on a cold cache
  it('registers only the modules a preset needs', async () => {
    used.length = 0;
    render(<PresetChart preset="pie" data={DATA.pie as never} />);
    await waitFor(() => expect(inst.setOption).toHaveBeenCalled());
    expect(used).toContain('pie');
    expect(used).not.toContain('sankey');
    expect(used).not.toContain('heatmap');
  });

  it('registers the chart module before creating the instance', async () => {
    // sankey is cold here: creating the instance first would leave its series type without a layout stage
    render(<PresetChart preset="sankey" data={DATA.sankey} />);
    await waitFor(() => expect(inst.setOption).toHaveBeenCalled());
    expect(init).toHaveBeenCalledTimes(1);
    expect(usedAtInit).toContain('sankey');
  });

  for (const preset of Object.keys(DATA) as PresetName[]) {
    it(`renders ${preset} and applies its option`, async () => {
      const props = { preset, data: DATA[preset] } as Parameters<typeof PresetChart>[0];
      const { getByRole } = render(<PresetChart {...props} />);
      await waitFor(() => expect(inst.setOption).toHaveBeenCalled());
      expect(getByRole('img')).toBeTruthy();
      const [opt, notMerge] = inst.setOption.mock.calls[0] as [Record<string, unknown>, boolean];
      expect(opt.series).toBeTruthy();
      expect(notMerge).toBe(true);
    });
  }

  it('disposes the instance on unmount', async () => {
    const { unmount } = render(<PresetChart preset="bar" data={DATA.bar} />);
    await waitFor(() => expect(inst.setOption).toHaveBeenCalled());
    unmount();
    expect(inst.dispose).toHaveBeenCalledTimes(1);
  });

  it('resizes when the element changes size', async () => {
    const { getByRole } = render(<PresetChart preset="bar" data={DATA.bar} />);
    await waitFor(() => expect(inst.setOption).toHaveBeenCalled());
    const el = getByRole('img');
    Object.defineProperty(el, 'clientWidth', { value: 300, configurable: true });
    Object.defineProperty(el, 'clientHeight', { value: 200, configurable: true });
    roCallback?.();
    expect(inst.resize).toHaveBeenCalled();
  });

  it('does not resize a zero-size element', async () => {
    render(<PresetChart preset="bar" data={DATA.bar} />);
    await waitFor(() => expect(inst.setOption).toHaveBeenCalled());
    roCallback?.();
    expect(inst.resize).not.toHaveBeenCalled();
  });
});

describe('tooltip formatters escape user-derived text', () => {
  const evil = '<img src=x onerror=alert(1)> & "q"';
  const html = (s: string) => {
    expect(s).not.toContain('<img');
    expect(s).toContain('&lt;img');
    expect(s).toContain('&amp;');
  };
  type Fmt = (p: unknown) => string;
  const fmt = (preset: PresetName, data: unknown) =>
    (PRESET_BUILDERS[preset] as (d: unknown) => { tooltip: { formatter: Fmt } })(data).tooltip
      .formatter as Fmt;
  it('scatterItic event name', () => {
    html(
      fmt(
        'scatterItic',
        DATA.scatterItic,
      )({ seriesName: 'Events', data: { name: evil }, value: [1, 2] }),
    );
  });
  it('pie, sankey, heatmap and axis tooltips', () => {
    html(fmt('pie', DATA.pie)({ marker: '', name: evil, value: 1, percent: 100 }));
    html(fmt('sankey', DATA.sankey)({ dataType: 'node', name: evil, value: 1 }));
    html(
      fmt(
        'sankey',
        DATA.sankey,
      )({ dataType: 'edge', data: { source: evil, target: 'b' }, value: 1 }),
    );
    html(fmt('heatmap', { ...DATA.heatmap, xLabels: [evil] } as never)({ value: [0, 0, 1] }));
    html(fmt('bar', DATA.bar)([{ axisValueLabel: evil, marker: '', seriesName: 's', value: 1 }]));
    html(fmt('bar', DATA.bar)([{ axisValueLabel: 'a', marker: '', seriesName: evil, value: 1 }]));
  });
});
