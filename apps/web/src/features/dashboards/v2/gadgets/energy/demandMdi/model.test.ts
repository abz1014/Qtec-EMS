import { describe, expect, it } from 'vitest';
import { siteMidnight } from '@qtech-ems/contracts';
import type { Trend } from '@/shared/api/types';
import { axisOf, overallPeak, peakPerBucket } from './model';

const D0 = siteMidnight(2026, 11, 1);
const DAY = 86_400_000;
const trend = (pts: Array<[number, number, number]>): Trend =>
  ({
    deviceId: 'a',
    tagKey: 'p_total',
    unit: 'kW',
    from: '',
    to: '',
    resolution: '1h',
    points: pts.map(([t, avg, max]) => ({
      ts: new Date(t).toISOString(),
      avg,
      min: null,
      max,
      nGood: 60,
    })),
  }) as Trend;

describe('peakPerBucket', () => {
  const starts = axisOf({ from: D0, to: D0 + 3 * DAY, label: '' }, 'day');

  it('one meter: the highest sample (max) of each day with its time', () => {
    const t = trend([
      [D0 + 3_600_000, 400, 520],
      [D0 + 10 * 3_600_000, 450, 610],
      [D0 + DAY + 5 * 3_600_000, 300, 330],
    ]);
    const s = peakPerBucket(starts, 'day', [t], 1);
    expect(s.peak).toEqual([610, 330, null]);
    expect(s.at[0]).toBe(D0 + 10 * 3_600_000);
    expect(overallPeak(s)).toEqual({ kw: 610, at: D0 + 10 * 3_600_000 });
  });

  it('several meters: highest sum of interval averages', () => {
    const a = trend([
      [D0, 100, 150],
      [D0 + 3_600_000, 200, 260],
    ]);
    const b = trend([
      [D0, 50, 70],
      [D0 + 3_600_000, 10, 30],
    ]);
    expect(peakPerBucket(starts, 'day', [a, b], 2).peak[0]).toBe(210);
  });

  it('a missing meter gives no peak instead of a lower one', () => {
    const a = trend([[D0, 100, 150]]);
    expect(peakPerBucket(starts, 'day', [a], 2).peak).toEqual([null, null, null]);
  });

  it('monthly buckets take the maximum of the days', () => {
    const m = axisOf(
      { from: siteMidnight(2026, 10, 1), to: siteMidnight(2026, 12, 1), label: '' },
      'month',
    );
    const t = trend([
      [siteMidnight(2026, 10, 5), 1, 700],
      [siteMidnight(2026, 10, 20), 1, 820],
      [siteMidnight(2026, 11, 2), 1, 640],
    ]);
    expect(peakPerBucket(m, 'month', [t], 1).peak).toEqual([820, 640]);
  });
});
