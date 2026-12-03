import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import { describe, expect, it } from 'vitest';
import {
  buildBarOption,
  buildHeatmapOption,
  buildLineOption,
  hatchDecal,
  nullGaps,
  samplesToPoints,
  withAlpha,
  type Point,
} from './options';
import { animationOptions } from './motion';
import { buildEChartsTheme, buildPalette } from './theme';
import { formatValue, periodSubtitle, tooltipFormatter } from './format';
// Registers the production module set. Imported statically (not inside the test): a cold dynamic import of
// echarts takes several seconds on a loaded machine and blew the 5 s per-test timeout.
import './EChartCore';

const p = buildPalette(() => '');
/* eslint-disable @typescript-eslint/no-explicit-any */
const opt = (o: unknown) => o as any;

describe('line option', () => {
  const points: Point[] = [
    [1000, 5],
    [2000, null],
    [3000, null],
    [4000, 7],
  ];
  const o = opt(
    buildLineOption({
      series: [{ name: 'kW', points, area: true }],
      palette: p,
      reducedMotion: false,
      unit: 'kW',
    }),
  );
  const s = o.series[0];

  it('keeps nulls as null and never connects them', () => {
    expect(s.data[1][1]).toBeNull();
    expect(s.connectNulls).toBe(false);
  });
  it('uses monotone smoothing so curves never overshoot', () => {
    expect(s.smooth).toBe(true);
    expect(s.smoothMonotone).toBe('x');
  });
  it('has a vertical gradient area fill', () => {
    expect(s.areaStyle.color.type).toBe('linear');
    expect(s.areaStyle.color.y2).toBe(1);
  });
  it('marks null runs with a hatched no-data area', () => {
    expect(s.markArea.data).toEqual([[{ xAxis: 1000 }, { xAxis: 4000 }]]);
    expect(s.markArea.itemStyle.decal).toBeDefined();
    expect(s.markArea.label.formatter).toBe('no data');
  });
  it('draws dashed limit lines with a rounded label tag', () => {
    const l = opt(
      buildLineOption({
        series: [{ name: 'kW', points }],
        palette: p,
        reducedMotion: false,
        limits: [{ value: 100, label: 'Limit' }],
        unit: 'kW',
      }),
    ).series[0].markLine.data[0];
    expect(l.lineStyle.type).toBe('dashed');
    expect(l.label.borderRadius).toBeGreaterThan(0);
    expect(l.label.formatter).toBe('Limit 100 kW');
  });
});

describe('quality and gaps', () => {
  it('turns non-good quality and non-finite values into null', () => {
    const pts = samplesToPoints([
      { t: 1, v: 1, q: 0 },
      { t: 2, v: 2, q: 1 },
      { t: 3, v: 3, q: 2 },
      { t: 4, v: NaN, q: 0 },
      { t: 5, v: 5 },
      { t: 6, v: null, q: 0 },
    ]);
    expect(pts.map((x) => x[1])).toEqual([1, null, null, null, null, null]);
  });
  it('finds leading and trailing gaps', () => {
    expect(
      nullGaps([
        [1, null],
        [2, 1],
        [3, null],
      ]),
    ).toEqual([
      [1, 2],
      [2, 3],
    ]);
  });
});

describe('bar option reference line', () => {
  it('stops before the in-progress bucket so it never dives to a partial value', () => {
    const o = opt(
      buildBarOption({
        categories: ['a', 'b', 'c'],
        series: [
          { name: 'x', values: [1, 2, 0.1], stack: 's' },
          { name: 'total', values: [3, 4, 0.2], line: true },
        ],
        palette: p,
        reducedMotion: false,
        inProgressIndex: 2,
      }),
    );
    expect(o.series[1].data).toEqual([3, 4, null]);
  });
});

describe('bar option', () => {
  const o = opt(
    buildBarOption({
      categories: ['a', 'b', 'c'],
      series: [
        { name: 'x', values: [1, 2, 3], stack: 's' },
        { name: 'y', values: [1, null, 3], stack: 's' },
      ],
      palette: p,
      reducedMotion: false,
      inProgressIndex: 2,
    }),
  );
  it('rounds only the top of a stack', () => {
    expect(o.series[0].itemStyle.borderRadius).toBe(0);
    expect(o.series[1].itemStyle.borderRadius).toEqual([6, 6, 0, 0]);
  });
  it('hatches the in-progress bucket and keeps nulls', () => {
    expect(o.series[1].data[2].itemStyle.decal).toBeDefined();
    expect(o.series[1].data[1]).toBeNull();
  });
});

describe('heatmap option', () => {
  const o = opt(
    buildHeatmapOption({
      xLabels: ['0', '1'],
      yLabels: ['Mon'],
      cells: [
        [0, 0, 4],
        [1, 0, null],
      ],
      palette: p,
      reducedMotion: false,
    }),
  );
  it('has rounded cells, a visualMap, and omits null cells', () => {
    expect(o.series[0].type).toBe('heatmap');
    expect(o.series[0].itemStyle.borderRadius).toBeGreaterThan(0);
    expect(o.visualMap.min).toBe(4);
    expect(o.series[0].data).toEqual([[0, 0, 4]]);
  });
});

describe('motion', () => {
  it('disables animation under reduced motion', () => {
    expect(animationOptions(true).animation).toBe(false);
    const o = opt(buildLineOption({ series: [], palette: p, reducedMotion: true }));
    expect(o.animation).toBe(false);
    expect(o.animationDurationUpdate).toBe(0);
  });
  it('uses a 300 ms update animation otherwise', () => {
    expect(animationOptions(false).animationDurationUpdate).toBe(300);
    // no intro animation: a chart must be complete on its first painted frame
    expect(animationOptions(false).animationDuration).toBe(0);
  });
});

describe('theme, colours, formatting', () => {
  it('builds the theme from CSS variables', () => {
    const pal = buildPalette((n) => (n === '--brand' ? '#123456' : ''));
    expect(pal.brand).toBe('#123456');
    const t = buildEChartsTheme(pal);
    expect(t.valueAxis.splitLine.lineStyle.type).toBe('dashed');
    expect(t.valueAxis.axisLine.show).toBe(false);
  });
  it('withAlpha handles hex and rgb', () => {
    expect(withAlpha('#ff0000', 0.5)).toBe('rgba(255,0,0,0.5)');
    expect(withAlpha('rgb(1 2 3)', 0.2)).toBe('rgba(1,2,3,0.2)');
    expect(hatchDecal('#000000').rotation).toBeGreaterThan(0);
  });
  it('formats values with units and nulls as No data', () => {
    expect(formatValue(1234.56, 'kW')).toBe('1,234.6 kW');
    expect(formatValue(null, 'kW')).toBe('No data');
    const html = tooltipFormatter('kW')([
      { seriesName: 'A', value: [1, 2], axisValueLabel: '10:00' },
    ]);
    expect(html).toContain('tabular-nums');
    expect(html).toContain('2 kW');
  });
  it('builds the period + timezone subtitle', () => {
    const s = periodSubtitle({
      label: 'Today',
      from: new Date('2026-01-01T00:00:00+05:00'),
      to: new Date('2026-01-01T16:25:00+05:00'),
      timeZone: 'Asia/Karachi',
    });
    expect(s).toBe('Today 00:00\u201316:25 · Asia/Karachi');
  });
});

describe('echarts registration', () => {
  it('registers heatmap, visualMap, markLine and markArea', () => {
    echarts.use(SVGRenderer); // test-only: headless SVG instead of canvas
    const render = (o: unknown) => {
      const c = echarts.init(null, undefined, {
        renderer: 'svg',
        ssr: true,
        width: 400,
        height: 200,
      });
      c.setOption(o as never);
      const m = c as unknown as {
        getModel: () => {
          getSeriesByType: (t: string) => Array<{ get: (k: string) => unknown }>;
          getComponent: (t: string) => unknown;
        };
      };
      const model = m.getModel();
      return { model, dispose: () => c.dispose() };
    };
    const heat = render(
      buildHeatmapOption({
        xLabels: ['0'],
        yLabels: ['Mon'],
        cells: [[0, 0, 1]],
        palette: p,
        reducedMotion: true,
      }),
    );
    expect(heat.model.getSeriesByType('heatmap')).toHaveLength(1);
    expect(heat.model.getComponent('visualMap')).toBeTruthy();
    heat.dispose();
    const line = render(
      buildLineOption({
        series: [
          {
            name: 'a',
            points: [
              [1, null],
              [2, 1],
            ],
          },
        ],
        palette: p,
        reducedMotion: true,
        limits: [{ value: 1, label: 'L' }],
      }),
    );
    const s = line.model.getSeriesByType('line')[0]!;
    expect(s.get('markLine')).toBeTruthy();
    expect(s.get('markArea')).toBeTruthy();
    line.dispose();
  });
});
