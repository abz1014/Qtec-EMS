import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { productionDayStart, siteDayStart } from '../series';
import { mockHandlers } from './index';

const ask = async (path: string, search = '') => {
  const url = new URL(`http://x/api/v1${path}${search}`);
  for (const h of mockHandlers) {
    const r = h({ path, url, method: 'GET', headers: new Headers() });
    if (r) return r.json();
  }
  return undefined;
};

const iso = (ms: number) => new Date(ms).toISOString();
const DAY = 86_400_000;

/** One shared series: every mock endpoint must give the Main Incomer the same energy today. */
describe('mock energy: one truth', () => {
  // The mock series is a function of "now" and today is empty/partial in the first hours of the site day
  // (Workshop only reports after 06:55 PKT), so pin the clock to a fixed PKT midday: time-of-day independent.
  const NOW = Date.parse('2026-12-15T07:00:00Z'); // 12:00 PKT
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });
  afterAll(() => {
    vi.useRealTimers();
  });
  const from = siteDayStart(NOW);
  const range = `from=${iso(from)}&to=${iso(from + DAY)}`;

  it('Main Incomer today (the production day, 06:00 to 06:00) is the same in /overview and in /energy/nodes by hour', async () => {
    const start = productionDayStart(NOW);
    const overview = await ask('/overview');
    const ov = overview.devices.find((d: { id: string }) => d.id === 'mtr-10').today_kwh;
    const hour = await ask(
      '/energy/nodes',
      `?deviceId=mtr-10&tagKey=e_act_del&grain=hour&from=${iso(start)}&to=${iso(start + DAY)}`,
    );
    expect(ov).toBeGreaterThan(0);
    expect(ov).toBeLessThan(
      (await ask('/energy/nodes', `?deviceId=mtr-10&tagKey=e_act_del&grain=day&${range}`))
        .devices[0].total,
    );
    expect(Math.abs(hour.devices[0].total - ov)).toBeLessThan(0.05); // sum of rounded hour buckets
  });

  it('Main Incomer calendar day is identical in /energy, /energy/nodes (day and hour) and the balance', async () => {
    const day = await ask('/energy/nodes', `?deviceId=mtr-10&tagKey=e_act_del&grain=day&${range}`);
    const hour = await ask(
      '/energy/nodes',
      `?deviceId=mtr-10&tagKey=e_act_del&grain=hour&${range}`,
    );
    const raw = await ask('/energy', `?deviceId=mtr-10&tagKey=e_act_del&grain=day&${range}`);
    const bal = await ask('/nodes/site1/energy-balance', `?tagKey=e_act_del&grain=day&${range}`);
    const d = day.devices[0].total;
    expect(d).toBeGreaterThan(0);
    expect(Math.abs(hour.devices[0].total - d)).toBeLessThan(0.05); // sum of rounded hour buckets
    expect(Math.abs(raw.tags[0].series[0].energyKwh - d)).toBeLessThan(0.001);
    expect(Math.abs(bal.summary.incomerKwh - d)).toBeLessThan(0.001);
  });

  it('children never exceed the parent, in any hour of the last 7 days', async () => {
    const wk = `from=${iso(from - 6 * DAY)}&to=${iso(from + DAY)}`;
    const r = await ask('/energy/nodes', `?tagKey=e_act_del&grain=hour&${wk}`);
    const by = (id: string) =>
      new Map(
        r.devices
          .find((x: { deviceId: string }) => x.deviceId === id)
          .series.map((b: { ts: string; energyKwh: number }) => [b.ts, b.energyKwh]),
      );
    const inc = by('mtr-10');
    const kids = ['mtr-11', 'mtr-12', 'mtr-13'].map(by);
    for (const [ts, v] of inc as Map<string, number>) {
      const sum = kids.reduce((a, m) => a + ((m.get(ts) as number | undefined) ?? 0), 0);
      expect(sum).toBeLessThanOrEqual(v);
    }
    const plant = r.nodes.find((n: { nodeId: string }) => n.nodeId === 'site1');
    expect(plant.basis).toBe('total_meter');
    expect(plant.childrenTotal).toBeLessThanOrEqual(plant.total);
    expect(plant.unmeteredTotal).toBeGreaterThan(0);
  });

  it('the node residual equals the dashboard Energy balance', async () => {
    const nodes = await ask('/energy/nodes', `?tagKey=e_act_del&grain=day&${range}`);
    const bal = await ask('/nodes/site1/energy-balance', `?tagKey=e_act_del&grain=day&${range}`);
    const plant = nodes.nodes.find((n: { nodeId: string }) => n.nodeId === 'site1');
    expect(Math.abs(plant.unmeteredTotal - bal.summary.residualKwh)).toBeLessThan(0.01);
  });
});
