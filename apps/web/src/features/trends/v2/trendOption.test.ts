import { describe, expect, it } from 'vitest';
import { alignBatch } from './batch';
import { seriesParam, systemTrend, SYSTEM_TRENDS } from './systemTrends';
import { tooltipFormatter, trendLineOption, trendStackedOption } from './trendOption';
import type { TrendBatchResponse } from '@qtech-ems/contracts';

const C = {
  brand: '#41934A',
  dark: '#377D3F',
  light: '#A9D8B3',
  series: ['#2E9E48', '#3E78C2', '#E6A423', '#6B7788', '#8A63C9', '#1F9E9A'],
  text: '#6b7280',
  grid: '#e6e9ed',
  axis: '#c9ced6',
  hi: '#DA5A5A',
  med: '#E6A423',
  lo: '#4F86D9',
};
const base = {
  categories: ['a', 'b', 'c', 'd'],
  times: [0, 3_600_000, 7_200_000, 10_800_000],
  unit: 'V',
  series: [{ name: 'S', data: [1, 2, 3, 4], dp: 1 }],
};

describe('trendLineOption', () => {
  it('draws the setpoint as a mark line on the first series', () => {
    const o = trendLineOption({ ...base, mark: { value: 253, label: 'Setpoint 253 V' } }, C);
    expect(o.series[0].markLine.data).toEqual([{ yAxis: 253 }]);
    expect(o.series[0].markLine.label.formatter).toBe('Setpoint 253 V');
  });
  it('shades the band between the categories nearest the alarm', () => {
    const o = trendLineOption({ ...base, band: { from: 3_600_000, to: 7_200_000 } }, C);
    expect(o.series[0].markArea.data).toEqual([[{ xAxis: 'b' }, { xAxis: 'c' }]]);
  });
  it('zooms to the window and adds a slider', () => {
    const o = trendLineOption({ ...base, zoom: { from: 3_600_000, to: 7_200_000 } }, C);
    expect(o.dataZoom).toHaveLength(2);
    expect(o.dataZoom[0]).toMatchObject({ startValue: 1, endValue: 2 });
  });
  it('puts the second axis series on the right', () => {
    const o = trendLineOption(
      {
        ...base,
        y2Name: 'kvar',
        series: [
          { name: 'PF', data: [1] },
          { name: 'Q', data: [1], axis: 1 },
        ],
      },
      C,
    );
    expect(o.yAxis).toHaveLength(2);
    expect(o.series.map((s: { yAxisIndex: number }) => s.yAxisIndex)).toEqual([0, 1]);
  });
  it('keeps gaps as null, never 0', () => {
    const o = trendLineOption({ ...base, series: [{ name: 'S', data: [1, null, 3] }] }, C);
    expect(o.series[0].data).toEqual([1, null, 3]);
  });
});

describe('tooltip', () => {
  it('escapes series names and axis labels', () => {
    const f = tooltipFormatter('kW', () => 0);
    const html = f([
      {
        axisValueLabel: '<b>x</b>',
        marker: '<i></i>',
        seriesName: '<img src=x onerror=alert(1)>',
        seriesIndex: 0,
        value: 12,
      },
    ]);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(html).toContain('<b>12</b> kW');
  });
  it('shows a missing value as a dash', () => {
    const f = tooltipFormatter('', () => 0);
    expect(
      f({ axisValueLabel: 't', marker: '', seriesName: 'S', seriesIndex: 0, value: null }),
    ).toContain('<b>-</b>');
  });
  it('is installed on the line and stacked options', () => {
    const l = trendLineOption(base, C);
    const s = trendStackedOption(
      { categories: ['a'], series: [{ name: '<s>', data: [1] }], colors: ['#000'], unit: 'kWh' },
      C,
    );
    expect(
      s.tooltip.formatter({
        axisValueLabel: 'a',
        marker: '',
        seriesName: '<s>',
        seriesIndex: 0,
        value: 1,
      }),
    ).toContain('&lt;s&gt;');
    expect(typeof l.tooltip.formatter).toBe('function');
  });
});

describe('system trends', () => {
  it('has the five line trends (Energy by Meter is a bar chart), none naming a meter', () => {
    expect(SYSTEM_TRENDS.map((t) => t.id)).toEqual([
      'site-load',
      'site-voltage',
      'current-phase',
      'pf-reactive',
      'demand-mdi',
    ]);
  });
  it('reads the site total through the node source', () => {
    expect(seriesParam(systemTrend('site-voltage')!, 'site1')).toBe(
      'node:site1:v_an,node:site1:v_bn,node:site1:v_cn',
    );
    expect(seriesParam(systemTrend('pf-reactive')!, 's')).toBe(
      'node:s:pf_total,node:s:q_total:right',
    );
    expect(seriesParam(systemTrend('demand-mdi')!, 's')).toBe('node:s:p_total');
  });
  it('requests at most 12 series', () => {
    for (const t of SYSTEM_TRENDS)
      expect(t.series.filter((s) => s.tag).length).toBeLessThanOrEqual(12);
  });
});

describe('alignBatch', () => {
  const pt = (ts: string, avg: number | null, max: number | null = avg) => ({
    ts,
    avg,
    min: avg,
    max,
    nGood: avg === null ? 0 : 1,
  });
  const res = {
    resolution: '1h',
    from: '',
    to: '',
    series: [
      {
        source: { kind: 'node', id: 's' },
        tagKey: 'a',
        unit: 'kW',
        points: [pt('2026-12-03T00:00:00Z', 1, 5), pt('2026-12-03T01:00:00Z', 2, 6)],
      },
      {
        source: { kind: 'node', id: 's' },
        tagKey: 'b',
        unit: 'V',
        points: [pt('2026-12-03T01:00:00Z', 7), pt('2026-12-03T02:00:00Z', null)],
      },
      {
        source: { kind: 'node', id: 's' },
        tagKey: 'c',
        unit: null,
        points: [],
        error: 'not_found',
      },
    ],
  } as unknown as TrendBatchResponse;
  it('unions timestamps, leaves gaps null and picks max when asked', () => {
    const a = alignBatch(res, ['max', 'avg']);
    expect(a.times).toHaveLength(3);
    expect(a.values[0]).toEqual([5, 6, null]);
    expect(a.values[1]).toEqual([null, 7, null]);
    expect(a.values[2]).toEqual([null, null, null]);
    expect(a.failed).toEqual([false, false, true]);
    expect(a.errors).toEqual([null, null, 'not_found']);
  });
  it('handles no response', () => {
    expect(alignBatch(undefined)).toEqual({
      times: [],
      values: [],
      units: [],
      failed: [],
      errors: [],
    });
  });
});
