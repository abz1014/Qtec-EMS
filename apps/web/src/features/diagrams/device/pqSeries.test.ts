import { describe, expect, it } from 'vitest';
import type { Trend } from '@/shared/api/types';
import { hasValues, trendPoints, unbalanceSeries } from './pqSeries';

const mk = (vals: (number | null)[]): Trend => ({
  deviceId: 'd',
  tagKey: 'x',
  unit: 'V',
  from: '2026-12-03T00:00:00Z',
  to: '2026-12-03T00:03:00Z',
  resolution: '1m',
  points: vals.map((v, i) => ({
    ts: new Date(Date.UTC(2026, 11, 3, 0, i)).toISOString(),
    avg: v,
    min: v,
    max: v,
    nGood: v === null ? 0 : 1,
  })),
});

describe('pq series', () => {
  it('computes unbalance as the largest deviation from the phase mean', () => {
    const s = unbalanceSeries([mk([230, 230]), mk([240, 240]), mk([220, 220])]);
    expect(s).toHaveLength(2);
    expect(s[0]![1]).toBeCloseTo((10 / 230) * 100, 6);
  });

  it('leaves a gap when any phase has no good value, never zero', () => {
    const s = unbalanceSeries([mk([230, null]), mk([240, 240]), mk([220, 220])]);
    expect(s[1]![1]).toBeNull();
    expect(s[0]![1]).not.toBeNull();
  });

  it('needs every phase', () => {
    expect(unbalanceSeries([mk([1]), undefined, mk([1])])).toEqual([]);
  });

  it('turns empty buckets into gaps', () => {
    const p = trendPoints(mk([50, null]));
    expect(p[1]![1]).toBeNull();
    expect(hasValues(p)).toBe(true);
    expect(hasValues(trendPoints(mk([null])))).toBe(false);
  });
});
