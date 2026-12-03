import { describe, expect, it } from 'vitest';
import type { Trend, TrendPoint } from '@/shared/api/types';
import { buildDemand } from '@/features/dashboards/gadgets/DemandMdi';
import { DEMAND_INTERVAL_MS, bucketMax, deviceDemand } from './demand';

const T0 = Date.parse('2026-12-03T00:00:00+05:00');
const MIN = 60_000;

function trend(values: (number | null)[], resolution: '1m' | '1h' = '1m'): Trend {
  const step = resolution === '1m' ? MIN : 3_600_000;
  const points: TrendPoint[] = values.map((v, i) => ({
    ts: new Date(T0 + i * step).toISOString(),
    avg: v,
    min: v === null ? null : v - 5,
    max: v === null ? null : v + 5,
    nGood: v === null ? 0 : 12,
  }));
  return {
    deviceId: 'd1',
    tagKey: 'p_total',
    unit: 'kW',
    from: new Date(T0).toISOString(),
    to: new Date(T0 + values.length * step).toISOString(),
    resolution,
    points,
  };
}

describe('device demand', () => {
  const values = Array.from({ length: 300 }, (_, i) => 300 + 80 * Math.sin(i / 40));

  it('peak and time equal the Plant Summary Peak demand for the same range', () => {
    const t = trend(values);
    const dash = buildDemand([t], 750);
    const dev = deviceDemand(t, 750);
    expect(dev.peakKw).toBe(dash.peakKw);
    expect(dev.peakAt).toBe(dash.peakAt);
    expect(dev.pctOfMdi).toBe(dash.pctOfMdi);
    // and the highest 15-minute point on the chart is that same peak
    expect(Math.max(...dev.profile.map((p) => p[1] ?? -Infinity))).toBe(dev.peakKw);
  });

  it('does not depend on the resolution the API returned (max of maxima)', () => {
    const fine = deviceDemand(trend(values), null);
    const coarse = buildDemand(
      [
        {
          ...trend(values),
          resolution: '1h',
          points: trend(values).points.filter((_, i) => i % 15 === 0),
        },
      ],
      null,
    );
    // a coarser trend can only miss samples, never invent a higher peak
    expect(coarse.peakKw!).toBeLessThanOrEqual(fine.peakKw!);
  });

  it('puts the peak on a drawn 15-minute point, including a live reading above every stored one', () => {
    const t = trend([100, 120, 110]);
    const live = { kw: 400, at: T0 + 20 * MIN };
    const dev = deviceDemand(t, 500, live);
    expect(dev.peakIsLive).toBe(true);
    expect(dev.peakKw).toBe(400);
    const marked = dev.profile.find((p) => p[0] === dev.peakBucketAt);
    expect(marked?.[1]).toBe(400);
  });

  it('shows no percentage without a configured MDI and flags a peak above it', () => {
    const t = trend([100, 900]);
    expect(deviceDemand(t, null).pctOfMdi).toBeNull();
    const over = deviceDemand(t, 800);
    expect(over.exceeded).toBe(true);
    expect(over.pctOfMdi).toBeGreaterThan(100);
  });

  it('keeps gaps as null buckets', () => {
    const profile = bucketMax(
      [
        [T0, 10],
        [T0 + 20 * MIN, null],
        [T0 + 40 * MIN, 30],
      ],
      DEMAND_INTERVAL_MS,
    );
    expect(profile).toEqual([
      [T0, 10],
      [T0 + 15 * MIN, null],
      [T0 + 30 * MIN, 30],
    ]);
  });
});
