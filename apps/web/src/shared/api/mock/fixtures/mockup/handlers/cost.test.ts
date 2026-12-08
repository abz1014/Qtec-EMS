import { afterEach, describe, expect, it } from 'vitest';
import { EMPTY_TARIFF, TariffDocSchema, isTariffConfigured } from '@qtech-ems/contracts';
import { getMockupData } from '../demo-data';
import { MOCKUP_PRESETS, ask, period } from './testUtil';
import { costHandler, mockupTariffDoc, type FxCostResponse } from './cost';
import { fxWeather, weatherHandler } from './weather';

const D = getMockupData();
const close = (a: number | null, b: number) => {
  expect(a).not.toBeNull();
  expect(Math.abs((a as number) - b)).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(b)));
};
afterEach(() => sessionStorage.clear());
/** Cost queries take a day/month/total grain, never the period's hour grain. */
const grainOf = (q: string, grain: string) => q.replace(/grain=\w+/, `grain=${grain}`);
const cost = async (search: string) =>
  (await ask(costHandler, '/cost', search))!.body as FxCostResponse;

describe('fixture GET /cost', () => {
  it.each(MOCKUP_PRESETS)(
    '%s: default is configured:false with the mockup numbers as a sample',
    async (preset) => {
      const { q: pq, from, to } = period(preset);
      const q = grainOf(pq, 'total');
      const c = await cost(q);
      expect(c.configured).toBe(false);
      expect(c.totals).toEqual({ offpeak: null, peak: null, mdi: null, fixed: null, total: null });
      expect(c.buckets).toEqual([]);
      expect(c.offpeakKwh).toBeNull();
      expect(c.warnings.join(' ')).toMatch(/Preview/);
      const want = D.cost(null, from, to, 'total');
      close(c.sample!.totals.total, want.total);
      close(c.sample!.totals.mdi, want.mdi);
      close(c.sample!.totals.fixed, want.fixed);
    },
  );

  it('?fixtureTariff=1 gives the real path: total = parts, energy kWh x rate', async () => {
    const { q, from, to } = period('last_30d');
    const c = await cost(`${grainOf(q, 'total')}&fixtureTariff=1`);
    expect(c.configured).toBe(true);
    const t = c.totals;
    close(
      t.total,
      (t.offpeak as number) + (t.peak as number) + (t.mdi as number) + (t.fixed as number),
    );
    const want = D.cost(null, from, to, 'total');
    close(t.offpeak, want.offpeak);
    close(t.peak, want.peak);
    close(t.mdi, want.mdi);
    close(t.fixed, want.fixed);
    close((c.offpeakKwh as number) * 32, want.offpeak);
    close((c.peakKwh as number) * 41, want.peak);
    close(c.mdiPeakKw, D.peakDemand(null, from, to, 'total').v!);
    expect(c.currency).toBe('PKR');
    expect(c.warnings).toEqual([]);
  });

  it('the tariff switch is remembered for the tab and cleared by =0', async () => {
    const q = grainOf(period('last_7d').q, 'total');
    await cost(`${q}&fixtureTariff=1`);
    expect((await cost(q)).configured).toBe(true);
    await cost(`${q}&fixtureTariff=0`);
    expect((await cost(q)).configured).toBe(false);
  });

  it('day and month buckets sum to the total (MDI and fixed charge allocated like the mockup)', async () => {
    for (const [preset, grain] of [
      ['last_30d', 'day'],
      ['last_12m_over_prev', 'month'],
    ] as const) {
      const { q, from, to } = period(preset);
      const c = await cost(`${grainOf(q, grain)}&fixtureTariff=1`);
      expect(c.buckets.length).toBeGreaterThan(0);
      expect(c.buckets[0]!.ts).toMatch(/\+05:00$/);
      const sum = (k: 'offpeak' | 'peak' | 'mdi' | 'fixed' | 'total') =>
        c.buckets.reduce((a, b) => a + (b[k] as number), 0);
      const want = D.cost(null, from, to, 'total');
      // energy and the fixed charge add up exactly; MDI is allocated per bucket (each bin's own peak),
      // so the bucket MDI follows the mockup's per-bin cost() rather than the range-wide peak
      close(sum('offpeak'), want.offpeak);
      close(sum('peak'), want.peak);
      close(sum('fixed'), want.fixed);
      close(
        sum('mdi'),
        D.cost(null, from, to, grain).reduce((a, b) => a + b.mdi, 0),
      );
      for (const b of c.buckets)
        close(
          b.total,
          (b.offpeak as number) + (b.peak as number) + (b.mdi as number) + (b.fixed as number),
        );
    }
  });

  it('data rules: empty = site total, ancestor wins, retired adds no energy', async () => {
    const { q: pq, from, to } = period('last_7d');
    const q = grainOf(pq, 'total');
    const total = (await cost(`${q}&fixtureTariff=1`)).totals.total;
    expect((await cost(`${q}&fixtureTariff=1&nodeIds=m01`)).totals.total).toBe(total);
    expect((await cost(`${q}&fixtureTariff=1&nodeIds=site1`)).totals.total).toBe(total);
    // area-a plus its own meter m02 is area-a only
    const both = await cost(`${q}&fixtureTariff=1&nodeIds=area-a,m02`);
    const one = await cost(`${q}&fixtureTariff=1&nodeIds=area-a`);
    expect(both.totals.total).toBe(one.totals.total);
    close(one.totals.offpeak, D.cost('area-a', from, to, 'total').offpeak);
    // a retired meter alone shows its own cost with a warning; in a multi-select it adds nothing
    const retired = await cost(`${q}&fixtureTariff=1&nodeIds=m12`);
    expect(retired.totals.offpeak as number).toBeGreaterThan(0);
    expect(retired.totals.offpeak as number).toBeLessThan(one.totals.offpeak as number);
    expect(retired.warnings.join(' ')).toMatch(/meter m12 is retired; showing its own cost/);
    const withRetired = await cost(`${q}&fixtureTariff=1&nodeIds=area-a,m12`);
    expect(withRetired.totals.total).toBe(one.totals.total);
    expect(withRetired.warnings).toEqual([]);
    expect((await ask(costHandler, '/cost', `${q}&nodeIds=nope`))!.status).toBe(404);
    expect((await ask(costHandler, '/cost', '?from=x&to=y'))!.status).toBe(400);
  });

  it('GET /cost/tariff: empty by default, the mockup tariff with the switch; writes pass on', async () => {
    const empty = (await ask(costHandler, '/cost/tariff'))!.body;
    expect(empty).toEqual(EMPTY_TARIFF);
    expect(isTariffConfigured(empty)).toBe(false);
    const t = (await ask(costHandler, '/cost/tariff', '?fixtureTariff=1'))!.body;
    expect(TariffDocSchema.safeParse(t).success).toBe(true);
    expect(isTariffConfigured(t)).toBe(true);
    expect(t).toEqual(mockupTariffDoc());
    expect(t).toMatchObject({
      offPeakRatePerKwh: 32,
      peakRatePerKwh: 41,
      mdiRatePerKw: 1250,
      fixedChargePerMonth: 150000,
      peakWindows: [{ startHour: 18, endHour: 22 }],
    });
    expect(await ask(costHandler, '/cost/tariff', '', 'PUT', {})).toBeUndefined();
  });
});

describe('fixture GET /weather', () => {
  it('serves the mockup weather for Lahore', async () => {
    const w = (await ask(weatherHandler, '/weather'))!.body;
    const m = D.weather();
    expect(w).toMatchObject({
      configured: true,
      online: true,
      location: { name: 'Lahore (example)', latitude: 31.5204, longitude: 74.3587 },
      tempC: m.tempC,
      feelsC: m.feelsC,
      condition: m.condition,
      icon: 'partly_cloudy',
      windKmh: m.windKmh,
      windDirDeg: m.windDirDeg,
      rainChancePct: m.rainChancePct,
      today: { highC: m.today.high, lowC: m.today.low },
      tomorrow: { highC: m.tomorrow.high, lowC: m.tomorrow.low },
      yesterday: { highC: m.yesterday.high, lowC: m.yesterday.low },
      yesterdayRainMm: m.yesterdayRainMm,
    });
    expect(Date.parse(w.updatedAt)).toBeLessThan(Date.now() + 1);
  });

  it('isDay follows the site clock', () => {
    const at = (h: number) => fxWeather(null, Date.UTC(2026, 11, 3, h - 5)).isDay;
    expect(at(13)).toBe(true);
    expect(at(23)).toBe(false);
  });

  it('?fixtureWeather=offline and =none answer the other shapes', async () => {
    const off = (await ask(weatherHandler, '/weather', '?fixtureWeather=offline'))!.body;
    expect(off).toMatchObject({
      configured: true,
      online: false,
      tempC: null,
      icon: null,
      today: null,
    });
    expect(off.location.name).toBe('Lahore (example)');
    const none = (await ask(weatherHandler, '/weather', '?fixtureWeather=none'))!.body;
    expect(none).toMatchObject({ configured: false, online: false, location: null });
    sessionStorage.clear();
    expect((await ask(weatherHandler, '/weather/location'))!.body).toMatchObject({
      latitude: 31.5204,
    });
    expect(await ask(weatherHandler, '/weather/location', '', 'PUT', {})).toBeUndefined();
  });
});
