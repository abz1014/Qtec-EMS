import { beforeEach, describe, expect, it } from 'vitest';
import * as engine from '../engine';
import { balanceHandler } from './balance';
import { costHandler, resetMockTariff } from './cost';
import { energyHandler } from './energy';
import { mockHierarchy } from './hierarchy';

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

  /** Add the first rates as the page does: preview, then save with its confirmation. */
  const addFirst = async () => {
    const preview = await call('/cost/tariff/versions/preview', 'POST', {
      action: 'create',
      tariff: TARIFF,
    })!.json();
    return call('/cost/tariff/versions', 'POST', { tariff: TARIFF, confirm: preview.confirm })!;
  };

  it('the one-step save is closed, as on PostgreSQL', () => {
    expect(call('/cost/tariff', 'PUT', TARIFF)!.status).toBe(410);
  });

  it('a change of past months is refused without its confirmation', async () => {
    const r = call('/cost/tariff/versions', 'POST', { tariff: TARIFF })!;
    expect(r.status).toBe(409);
    expect((await r.json()).details.months.length).toBeGreaterThan(0);
  });

  it('the first version stores the tariff for the session and cost then computes', async () => {
    expect((await (await addFirst()).json()).tariff.offPeakRatePerKwh).toBe(32);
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
    expect(call('/cost/tariff/versions', 'POST', { tariff: bad })!.status).toBe(400);
  });

  it('rates with no energy rates are 400, on the preview and on a new version (answer 149)', () => {
    const none = { ...TARIFF, offPeakRatePerKwh: null, peakRatePerKwh: null };
    expect(
      call('/cost/tariff/versions/preview', 'POST', { action: 'create', tariff: none })!.status,
    ).toBe(400);
    expect(call('/cost/tariff/versions', 'POST', { tariff: none })!.status).toBe(400);
  });

  it('a version edit with no energy rates is 400 and the version keeps its rates', async () => {
    const added = await (await addFirst()).json();
    const r = call(`/cost/tariff/versions/${added.id}`, 'PUT', {
      tariff: { ...TARIFF, offPeakRatePerKwh: null },
    })!;
    expect(r.status).toBe(400);
    expect((await r.json()).message).toBe(
      'Enter the energy rates: the off-peak rate, and the peak rate when there are peak hours',
    );
    expect((await call('/cost/tariff', 'GET')!.json()).offPeakRatePerKwh).toBe(32);
  });

  it('bad query is 400', () => {
    expect(call('/cost?from=x&to=y')!.status).toBe(400);
  });
});

describe('mock cost handler: partial data', () => {
  beforeEach(resetMockTariff);

  it('sends the partial sentence and the flag when a selected meter is offline', async () => {
    const preview = await call('/cost/tariff/versions/preview', 'POST', {
      action: 'create',
      tariff: TARIFF,
    })!.json();
    call('/cost/tariff/versions', 'POST', { tariff: TARIFF, confirm: preview.confirm });
    const meter = mockHierarchy().nodes.find((n) => n.deviceId)!;
    engine.setOnline(meter.deviceId!, false);
    const b = await call(`${Q}&nodeIds=${meter.id}`)!.json();
    engine.setOnline(meter.deviceId!, true);
    expect(b.incomplete).toBe(true);
    expect(b.warnings.join(' ')).toContain('The total is partial: data from 0 of 1 meter');
  });
});

describe('mock balance and energy handlers: coverage fields', () => {
  it('send coverage, the estimated parts and each meter share', async () => {
    const range = 'from=2026-11-10T00:00:00%2B05:00&to=2026-11-11T00:00:00%2B05:00';
    const root = mockHierarchy().nodes.find((n) => n.parentId === null)!;
    const get = (h: typeof balanceHandler, path: string) =>
      h({
        path: path.split('?')[0]!,
        method: 'GET',
        body: undefined,
        url: new URL(`http://x${path}`),
        headers: new Headers(),
      })!.json();
    const bal = await get(balanceHandler, `/nodes/${root.id}/energy-balance?grain=day&${range}`);
    expect(bal.coverage.expected).toBeGreaterThan(0);
    expect(bal.summary).toHaveProperty('estimatedPct');
    expect(bal.summary).toHaveProperty('incomerEstimatedKwh');
    const en = await get(energyHandler, `/energy/nodes?grain=day&tagKey=e_act_del&${range}`);
    expect(en.nodes.some((n: { coverage?: unknown }) => n.coverage)).toBe(true);
    expect(en.devices.every((d: object) => 'coverage' in d)).toBe(true);
  });
});
