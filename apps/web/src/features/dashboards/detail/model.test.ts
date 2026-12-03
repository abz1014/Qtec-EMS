import { describe, expect, it } from 'vitest';
import type { Trend } from '@/shared/api/types';
import { buildDemand } from '../gadgets/DemandMdi';
import {
  combinePoints,
  fmtDigits,
  fmtQuality,
  fmtSiteDateTime,
  powerFactorOf,
  seriesStats,
  statSummary,
} from './model';
import { lineSeriesFor } from './views/lineDetail';
import { buildGrid, luminance } from './views/heatmapDetail';
import { eventsInPeriod } from './views/eventsDetail';
import { pfOf } from './views/pfDetail';
import { buildHeatmap } from '../gadgets/Heatmap';

describe('combinePoints', () => {
  const a: Array<[number, number | null]> = [
    [1, 10],
    [2, 20],
    [3, null],
  ];
  const b: Array<[number, number | null]> = [
    [1, 30],
    [2, 40],
    [3, 50],
  ];
  it('sums, averages and takes the maximum pointwise; a gap in any series is a gap', () => {
    expect(combinePoints([a, b], 'sum')).toEqual([
      [1, 40],
      [2, 60],
      [3, null],
    ]);
    expect(combinePoints([a, b], 'avg')[0]).toEqual([1, 20]);
    expect(combinePoints([a, b], 'max')[1]).toEqual([2, 40]);
    expect(combinePoints([a], 'sum')).toBe(a);
    expect(combinePoints([], 'sum')).toEqual([]);
  });
});

describe('seriesStats', () => {
  it('min, max, average and latest ignore gaps; quality counts them', () => {
    const s = seriesStats([
      [1, 10],
      [2, null],
      [3, 30],
      [4, 20],
    ]);
    expect(s.min).toEqual({ value: 10, ts: 1 });
    expect(s.max).toEqual({ value: 30, ts: 3 });
    expect(s.avg).toBe(20);
    expect(s.latest).toEqual({ value: 20, ts: 4 });
    expect(s.present).toBe(3);
    expect(s.qualityPct).toBe(75);
  });
  it('an all-gap series has no statistics, not zeros', () => {
    const s = seriesStats([[1, null]]);
    expect(s.min).toBeNull();
    expect(s.avg).toBeNull();
    expect(s.qualityPct).toBe(0);
    expect(statSummary(s, 1, 'kW').find((i) => i.label === 'Average')?.value).toBe('—');
  });
});

describe('formatting', () => {
  it('shows a dash for missing values and no space before a percent sign', () => {
    expect(fmtDigits(null, 1, 'kW')).toBe('—');
    expect(fmtDigits(12.345, 1, 'kW')).toBe('12.3 kW');
    expect(fmtDigits(65.4, 1, '%')).toBe('65.4%');
    expect(fmtQuality(100)).toBe('100%');
    expect(fmtQuality(null)).toBe('—');
  });
  it('writes site time unambiguously', () => {
    expect(fmtSiteDateTime(Date.parse('2026-12-02T11:25:00Z'))).toBe('2026-12-02 16:25');
  });
  it('converts W and MW to kW', () => {
    expect(powerFactorOf('W')).toEqual({ factor: 0.001, unit: 'kW' });
    expect(powerFactorOf('MW')?.factor).toBe(1000);
    expect(powerFactorOf('V')).toBeNull();
  });
});

const trend = (unit: string, pts: Array<[string, number | null, number]>): Trend => ({
  deviceId: 'a',
  tagKey: 'p_total',
  unit,
  from: '',
  to: '',
  resolution: '1m',
  points: pts.map(([ts, avg, nGood]) => ({ ts, avg, min: avg, max: avg, nGood })),
});

describe('lineSeriesFor', () => {
  const t1 = trend('kW', [
    ['2026-12-02T10:00:00Z', 100, 5],
    ['2026-12-02T10:01:00Z', 90, 0],
  ]);
  const t2 = trend('W', [
    ['2026-12-02T10:00:00Z', 50_000, 5],
    ['2026-12-02T10:01:00Z', 60_000, 5],
  ]);
  const by = new Map([
    ['a', t1],
    ['b', t2],
  ]);
  const units = [
    { name: 'A', deviceIds: ['a'] },
    { name: 'B', deviceIds: ['b'] },
  ];
  it('kpi: one total line; a sample without good readings is a gap, W is converted to kW', () => {
    const [total] = lineSeriesFor('kpi', units, by, 'sum', false);
    expect(total!.name).toBe('Total');
    expect(total!.points.map((p) => p[1])).toEqual([150, null]);
  });
  it('kpi: shows each source on request, and honours the aggregate', () => {
    expect(lineSeriesFor('kpi', units, by, 'avg', true).map((s) => s.name)).toEqual([
      'Total',
      'A',
      'B',
    ]);
    expect(lineSeriesFor('kpi', units, by, 'max', false)[0]!.points[0]![1]).toBe(100);
  });
  it('line profile: one line per source', () => {
    expect(lineSeriesFor('line_profile', units, by, 'sum', false).map((s) => s.name)).toEqual([
      'A',
      'B',
    ]);
  });
  it('demand: plots what the tile calls the peak (highest sample of one meter)', () => {
    const one = lineSeriesFor('demand_mdi', [units[0]!], new Map([['a', t1]]), 'sum', false)[0]!;
    expect(one.points[0]![1]).toBe(100);
    expect(buildDemand([t1], 750).peakKw).toBe(100);
  });
  it('demand: a missing meter leaves no line rather than a lower sum', () => {
    const s = lineSeriesFor('demand_mdi', units, new Map([['a', t1]]), 'sum', false)[0]!;
    expect(s.points).toEqual([]);
  });
});

describe('power factor per interval', () => {
  it('is kWh over the apparent energy; null when either energy is missing', () => {
    expect(pfOf(80, 60)).toBeCloseTo(0.8);
    expect(pfOf(null, 60)).toBeNull();
    expect(pfOf(80, null)).toBeNull();
    expect(pfOf(0, 0)).toBeNull();
  });
});

describe('heat map grid', () => {
  const energy = {
    grain: 'hour' as const,
    from: '',
    to: '',
    tags: [
      {
        deviceId: 'a',
        tagKey: 'e_act_del',
        unit: 'kWh',
        series: [0, 1, 2, 3].map((h) => ({
          ts: new Date(Date.parse('2026-12-01T19:00:00Z') + h * 3_600_000).toISOString(),
          energy: null,
          energyKwh: h === 1 ? undefined : 10 * (h + 1),
          nOk: 60,
          nGap: 0,
          nReset: 0,
          minutes: 60,
          expectedMinutes: 60,
          complete: true,
        })),
      },
    ],
  };
  it('totals each day and hour and marks totals with a missing hour as a lower bound', () => {
    const from = Date.parse('2026-12-01T19:00:00Z');
    const data = buildHeatmap(['a'], energy, from, from + 4 * 3_600_000, 'e_act_del');
    const g = buildGrid(data);
    expect(g.v[0]!.slice(0, 4)).toEqual([10, null, 30, 40]);
    expect(g.dayTotals[0]).toEqual({ sum: 80, missing: 1 });
    // hours after the period are not missing
    expect(g.v[0]![5]).toBeUndefined();
    expect(g.hourTotals[5]).toEqual({ sum: null, missing: 0 });
    expect(g.hourTotals[1]).toEqual({ sum: null, missing: 1 });
    expect(g.grand).toBe(80);
    expect([g.min, g.max]).toEqual([10, 40]);
  });
  it('luminance tells light fills from dark', () => {
    expect(luminance('#ffffff')).toBeCloseTo(1);
    expect(luminance('#000000')).toBe(0);
    expect(luminance('#78aef5')).toBeGreaterThan(0.4);
    expect(luminance('#3e78c2')).toBeLessThan(0.3);
    expect(luminance('rgb(1,2,3)')).toBe(0.5);
  });
});

describe('eventsInPeriod', () => {
  const e = (time: string, deviceId: string | null) => ({ time, deviceId });
  const items = [
    e('2026-12-02T10:00:00Z', 'a'),
    e('2026-12-02T09:00:00Z', 'b'),
    e('2026-12-02T08:00:00Z', null),
    e('2026-12-01T08:00:00Z', 'a'),
  ];
  const from = Date.parse('2026-12-02T00:00:00Z');
  const to = Date.parse('2026-12-03T00:00:00Z');
  it('keeps events inside the period; site-wide events always match a device scope', () => {
    expect(eventsInPeriod(items, from, to, null)).toHaveLength(3);
    expect(eventsInPeriod(items, from, to, ['a'])).toHaveLength(2);
  });
});
