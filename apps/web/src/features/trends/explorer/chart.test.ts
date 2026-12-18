import { describe, expect, it } from 'vitest';
import type { TrendSeriesResult } from '@qtech-ems/contracts';
import {
  breakGaps,
  exploreOption,
  exploreTooltip,
  noDataBands,
  pointsOf,
  stepOf,
  type ExploreSeries,
} from './chart';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.UTC(2026, 11, 3, 0, 0);

const res = (pts: Array<[number, number | null, number?]>): TrendSeriesResult =>
  ({
    source: { kind: 'device', id: 'm1' },
    tagKey: 'p_total',
    unit: 'kW',
    points: pts.map(([t, avg, nGood]) => ({
      ts: new Date(t).toISOString(),
      avg,
      min: null,
      max: avg === null ? null : avg + 5,
      nGood: nGood ?? 60,
    })),
  }) as TrendSeriesResult;

describe('pointsOf: a reading that is not good is a gap, never a value', () => {
  it('a bucket with no good sample or no average has no value (not zero)', () => {
    const p = pointsOf(
      res([
        [T0, 10],
        [T0 + HOUR, 11, 0],
        [T0 + 2 * HOUR, null],
      ]),
    );
    expect(p.map((x) => x.v)).toEqual([10, null, null]);
  });
  it('field max reads the hour peak, falling back to the average', () => {
    expect(pointsOf(res([[T0, 10]]), 'max')[0]!.v).toBe(15);
  });
  it('keeps the number of good samples for the tooltip', () => {
    expect(pointsOf(res([[T0, 10, 42]]))[0]!.n).toBe(42);
  });
});

describe('breakGaps: missing time is a break, never a joined line', () => {
  it('inserts a null after a point that is followed by more than 1.5 steps of nothing', () => {
    const out = breakGaps(
      [
        { t: T0, v: 1 },
        { t: T0 + HOUR, v: 2 },
        { t: T0 + 5 * HOUR, v: 3 },
      ],
      HOUR,
    );
    expect(out.map((p) => [p.t - T0, p.v])).toEqual([
      [0, 1],
      [HOUR, 2],
      [2 * HOUR, null],
      [5 * HOUR, 3],
    ]);
  });
  it('leaves a complete series alone, and a slightly late point (under 1.5 steps)', () => {
    const pts = [
      { t: T0, v: 1 },
      { t: T0 + HOUR, v: 2 },
      { t: T0 + 2.4 * HOUR, v: 3 },
    ];
    expect(breakGaps(pts, HOUR)).toEqual(pts);
  });
  it('step of a resolution', () => {
    expect(stepOf('1m')).toBe(MIN);
    expect(stepOf('1h')).toBe(HOUR);
    expect(stepOf('1d')).toBe(24 * HOUR);
    expect(stepOf(undefined)).toBe(MIN);
  });
});

describe('noDataBands: only where no series has a reading', () => {
  it('one series missing while the other has data is no band; both missing is', () => {
    const a = [
      { t: T0, v: 1 },
      { t: T0 + HOUR, v: 1 },
      { t: T0 + 4 * HOUR, v: 1 },
    ];
    const b = [
      { t: T0, v: 1 },
      { t: T0 + HOUR, v: 1 },
      { t: T0 + 2 * HOUR, v: 1 },
      { t: T0 + 3 * HOUR, v: 1 },
      { t: T0 + 4 * HOUR, v: 1 },
    ];
    expect(noDataBands([a, b], HOUR)).toEqual([]);
    expect(noDataBands([a], HOUR)).toEqual([[T0 + HOUR, T0 + 4 * HOUR]]);
  });
});

const series = (over: Partial<ExploreSeries> & { name: string }): ExploreSeries => ({
  color: '#2E9E48',
  unit: 'kW',
  dp: 0,
  axis: 0,
  points: [
    { t: T0, v: 1, n: 60 },
    { t: T0 + HOUR, v: 2, n: 60 },
  ],
  ...over,
});
const base = { range: { from: T0, to: T0 + 2 * HOUR }, step: HOUR };

describe('exploreOption', () => {
  it('draws on a real time axis in site time with the range as its bounds', () => {
    const o = exploreOption({ ...base, series: [series({ name: 'a' })], axisTitles: ['kW'] });
    expect(o.xAxis.type).toBe('time');
    expect(o.useUTC).toBe(true);
    expect([o.xAxis.min, o.xAxis.max]).toEqual([T0, T0 + 2 * HOUR]);
    expect(o.yAxis).toHaveLength(1);
    expect(o.yAxis[0].name).toBe('kW');
  });
  it('same unit: one axis; two units: a left and a right axis, each named by its unit', () => {
    const two = exploreOption({
      ...base,
      series: [series({ name: 'a' }), series({ name: 'b', unit: 'kvar', axis: 1 })],
      axisTitles: ['kW', 'kvar'],
    });
    expect(two.yAxis.map((a: { name: string }) => a.name)).toEqual(['kW', 'kvar']);
    expect(two.yAxis[1].position).toBe('right');
    expect(two.series.map((s: { yAxisIndex: number }) => s.yAxisIndex)).toEqual([0, 1]);
  });
  it('a gap in a series is a null point (the line breaks), the data keeps [time, value, n]', () => {
    const o = exploreOption({
      ...base,
      range: { from: T0, to: T0 + 6 * HOUR },
      series: [
        series({
          name: 'a',
          points: [
            { t: T0, v: 1, n: 60 },
            { t: T0 + 5 * HOUR, v: 2, n: 60 },
          ],
        }),
      ],
      axisTitles: ['kW'],
    });
    const data = o.series[0].data as Array<[number, number | null, number?]>;
    expect(data.map((d) => d[1])).toEqual([1, null, 2]);
    expect(o.series[0].connectNulls).toBe(false);
  });
  it('a no-data band covers a stretch where nothing was read; an alarm band and setpoint are added to the first series', () => {
    const o = exploreOption({
      ...base,
      range: { from: T0, to: T0 + 6 * HOUR },
      series: [
        series({
          name: 'a',
          points: [
            { t: T0, v: 1 },
            { t: T0 + 5 * HOUR, v: 2 },
          ],
        }),
      ],
      axisTitles: ['kW'],
      mark: { value: 253, label: 'Setpoint 253.0' },
      band: { from: T0 + HOUR, to: T0 + 2 * HOUR },
    });
    expect(o.series[0].markArea.data).toHaveLength(2);
    expect(o.series[0].markLine.data[0].yAxis).toBe(253);
  });
  it('a reference line (contract MDI) never counts as data for the no-data bands', () => {
    const o = exploreOption({
      ...base,
      series: [
        series({ name: 'a' }),
        series({
          name: 'MDI',
          reference: true,
          dashed: true,
          points: [
            { t: T0, v: 9 },
            { t: T0 + 2 * HOUR, v: 9 },
          ],
        }),
      ],
      axisTitles: ['kW'],
    });
    expect(o.series[0].markArea).toBeUndefined();
    expect(o.series[1].lineStyle.type).toBe('dashed');
  });
});

describe('tooltip: value, unit, time in site time, and the good samples', () => {
  const fmt = exploreTooltip(
    (i) => ['kW', 'V'][i] ?? '',
    () => 1,
  );
  it('shows the time in site time, value and unit per series', () => {
    const html = fmt([
      { value: [T0, 12.34, 60], marker: '', seriesName: 'Load', seriesIndex: 0 },
      { value: [T0, 231, undefined], marker: '', seriesName: 'Volt', seriesIndex: 1 },
    ]);
    // 00:00 UTC is 05:00 site time
    expect(html).toContain('03 Dec 2026 05:00');
    expect(html).toContain('<b>12.3</b> kW');
    expect(html).toContain('(60 good)');
    expect(html).toContain('<b>231.0</b> V');
  });
  it('escapes series names and says "no reading" for a gap', () => {
    const html = fmt([
      { value: [T0, null], marker: '', seriesName: '<img src=x>', seriesIndex: 0 },
    ]);
    expect(html).toContain('&lt;img');
    expect(html).toContain('no reading');
  });
});
