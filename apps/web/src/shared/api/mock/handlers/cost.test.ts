import { beforeEach, describe, expect, it } from 'vitest';
import { costHandler, resetMockTariff } from './cost';

const call = (path: string, method = 'GET', body?: unknown) =>
  costHandler({
    path: path.split('?')[0]!,
    method,
    body,
    url: new URL(`http://x${path}`),
    headers: new Headers(),
  });
const Q = '/cost?from=2026-11-10T00:00:00%2B05:00&to=2026-11-11T00:00:00%2B05:00';
const TARIFF = {
  schemaVersion: 1,
  currency: 'PKR',
  peakWindows: [{ startHour: 18, endHour: 22 }],
  peakRatePerKwh: 41,
  offPeakRatePerKwh: 32,
  mdiRatePerKw: 1250,
  fixedChargePerMonth: 150000,
};

describe('mock cost handler', () => {
  beforeEach(resetMockTariff);

  it('ignores other paths', () => {
    expect(call('/devices')).toBeUndefined();
  });

  it('is not configured by default, with no amounts', async () => {
    const b = await call(Q)!.json();
    expect(b).toMatchObject({ configured: false, totals: { total: null }, buckets: [] });
  });

  it('PUT stores the tariff for the session and cost then computes', async () => {
    expect((await call('/cost/tariff', 'PUT', TARIFF)!.json()).offPeakRatePerKwh).toBe(32);
    const b = await call(`${Q}&grain=day`)!.json();
    expect(b.configured).toBe(true);
    expect(b.peakKwh).toBe(200);
    expect(b.offpeakKwh).toBe(1000);
    expect(b.totals.offpeak).toBe(32000);
    expect(b.buckets).toHaveLength(1);
    expect(b.buckets[0].total).toBeCloseTo(b.totals.total, 1);
  });

  it('overlapping windows are 400', () => {
    const bad = {
      ...TARIFF,
      peakWindows: [
        { startHour: 18, endHour: 22 },
        { startHour: 20, endHour: 23 },
      ],
    };
    expect(call('/cost/tariff', 'PUT', bad)!.status).toBe(400);
  });

  it('bad query is 400', () => {
    expect(call('/cost?from=x&to=y')!.status).toBe(400);
  });
});
