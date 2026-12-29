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
import { mergeOption } from './mergeOption';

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

  // a card re-renders on every live reading and hands over a new object with the same numbers: rebuilding the
  // chart each time kept the page busy without end
  it('draws once for new data objects with the same content, again when a value changes', async () => {
    const data = () => ({
      categories: ['a', 'b'],
      series: [{ name: 's', data: [1, null] }],
      yAxis: { min: 0, max: 3 },
    });
    const { rerender } = render(<PresetChart preset="line" data={data()} />);
    await waitFor(() => expect(inst.setOption).toHaveBeenCalled());
    for (let i = 0; i < 20; i++) rerender(<PresetChart preset="line" data={data()} />);
    expect(inst.setOption).toHaveBeenCalledTimes(1);
    rerender(
      <PresetChart preset="line" data={{ ...data(), series: [{ name: 's', data: [1, 2] }] }} />,
    );
    await waitFor(() => expect(inst.setOption).toHaveBeenCalledTimes(2));
  });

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

describe('units are escaped too', () => {
  const evil = '<b onclick=x>';
  type Fmt = (p: unknown) => string;
  const fmt = (preset: PresetName, data: unknown) =>
    (PRESET_BUILDERS[preset] as (d: unknown) => { tooltip: { formatter: Fmt } })(data).tooltip
      .formatter as Fmt;
  const ok = (s: string) => {
    expect(s).not.toContain('<b onclick');
    expect(s).toContain('&lt;b onclick=x&gt;');
  };
  it('pie, sankey, heatmap and axis tooltips', () => {
    ok(
      fmt('pie', { ...DATA.pie, unit: evil } as never)({
        marker: '',
        name: 'a',
        value: 1,
        percent: 1,
      }),
    );
    ok(
      fmt('sankey', { ...DATA.sankey, unit: evil } as never)({
        dataType: 'node',
        name: 'a',
        value: 1,
      }),
    );
    ok(fmt('heatmap', { ...DATA.heatmap, unit: evil } as never)({ value: [0, 0, 1] }));
    ok(
      fmt('bar', { ...DATA.bar, unit: evil } as never)([
        { axisValueLabel: 'a', marker: '', seriesName: 's', value: 1 },
      ]),
    );
  });
});

describe('preset options (kit additions)', () => {
  const build = (p: PresetName, d: unknown) =>
    (PRESET_BUILDERS[p] as (x: unknown) => Record<string, any>)(d); // eslint-disable-line @typescript-eslint/no-explicit-any
  it('hbar: axis max and a label suffix', () => {
    const o = build('hbar', { ...DATA.hbar, axisMax: 100, labelSuffix: ' %' });
    expect(o.xAxis.max).toBe(100);
    expect(o.series[0].label.formatter({ value: 5 })).toMatch(/5 %$/);
    expect(build('hbar', DATA.hbar).xAxis.max).toBeUndefined();
  });
  it('lineOverlayBar: y2 axis range and step', () => {
    const o = build('lineOverlayBar', {
      ...DATA.lineOverlayBar,
      y2Name: 'PF',
      y2Axis: { min: 0, max: 1, interval: 0.25 },
    });
    expect(o.yAxis[1]).toMatchObject({ min: 0, max: 1, interval: 0.25 });
  });
  it('sankey: value labels', () => {
    const o = build('sankey', { ...DATA.sankey, valueLabels: true, unit: 'kWh' });
    expect(o.series[0].label.formatter({ name: 'a', value: 1200 })).toContain('kWh');
    expect(build('sankey', DATA.sankey).series[0].label.formatter).toBeUndefined();
  });
  it('heatmap: hidden or labelled colour scale', () => {
    expect(build('heatmap', { ...DATA.heatmap, scale: 'hidden' }).visualMap.show).toBe(false);
    expect(build('heatmap', DATA.heatmap).visualMap.show).toBeUndefined();
    expect(
      build('heatmap', { ...DATA.heatmap, scaleText: ['9 kW', '1 kW'] }).visualMap.text,
    ).toEqual(['9 kW', '1 kW']);
  });
  it('mergeOption merges objects and series by index', () => {
    const base = {
      grid: { top: 8, left: 8 },
      series: [{ type: 'bar', barMaxWidth: 20 }, { type: 'line' }],
    };
    const m = mergeOption(base, { grid: { top: 4 }, series: [{ barMaxWidth: 12 }] });
    expect(m.grid).toEqual({ top: 4, left: 8 });
    expect(m.series[0]).toEqual({ type: 'bar', barMaxWidth: 12 });
    expect(m.series[1]).toEqual({ type: 'line' });
    expect(base.grid.top).toBe(8);
  });
  it('draws every value scale with its top number kept', async () => {
    render(<PresetChart preset="bar" data={DATA.bar} />);
    await waitFor(() => expect(inst.setOption).toHaveBeenCalled());
    const opt = inst.setOption.mock.calls.at(-1)![0] as {
      yAxis: { axisLabel: { showMaxLabel?: boolean } };
    };
    expect(opt.yAxis.axisLabel.showMaxLabel).toBe(true);
  });

  it('PresetChart applies option overrides to the chart', async () => {
    render(<PresetChart preset="bar" data={DATA.bar} option={{ grid: { top: 1 } }} />);
    await waitFor(() => expect(inst.setOption).toHaveBeenCalled());
    expect((inst.setOption.mock.calls.at(-1)![0] as { grid: { top: number } }).grid.top).toBe(1);
  });
});

describe('option overrides: safety and stability', () => {
  it('ignores override items beyond the base length', () => {
    const m = mergeOption(
      { series: [{ type: 'bar' }] },
      { series: [{ barMaxWidth: 5 }, { type: 'line' }] },
    );
    expect(m.series).toEqual([{ type: 'bar', barMaxWidth: 5 }]);
  });
  it('skips __proto__, constructor and prototype keys', () => {
    const evil = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"x":1},"prototype":{"y":1},"ok":1}',
    );
    const m = mergeOption({ a: 1 }, evil);
    expect(m.ok).toBe(1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(m).sort()).toEqual(['a', 'ok']);
    expect(Object.getPrototypeOf(m)).toBe(Object.prototype);
  });
  it('an inline option literal does not re-apply the option on every render', async () => {
    const { rerender } = render(
      <PresetChart preset="bar" data={DATA.bar} option={{ grid: { top: 3 } }} />,
    );
    await waitFor(() => expect(inst.setOption).toHaveBeenCalled());
    const n = inst.setOption.mock.calls.length;
    rerender(<PresetChart preset="bar" data={DATA.bar} option={{ grid: { top: 3 } }} />);
    rerender(<PresetChart preset="bar" data={DATA.bar} option={{ grid: { top: 3 } }} />);
    expect(inst.setOption.mock.calls.length).toBe(n);
    rerender(<PresetChart preset="bar" data={DATA.bar} option={{ grid: { top: 4 } }} />);
    await waitFor(() => expect(inst.setOption.mock.calls.length).toBe(n + 1));
  });
});
