import { describe, expect, it } from 'vitest';
import type { NodeEnergy } from '@qtech-ems/contracts';
import { MOCKUP_MAIN, getMockupData } from '../demo-data';
import { MOCKUP_PRESETS, ask, period } from './testUtil';
import { energyHandler } from './energy';
import { balanceHandler } from './balance';
import { healthHandler } from './health';
import { isoOf } from './fxCommon';

const D = getMockupData();
const close = (a: number | null, b: number) => {
  expect(a).not.toBeNull();
  expect(Math.abs((a as number) - b)).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(b)));
};
const nodeEnergy = async (search: string) =>
  (await ask(energyHandler, '/energy/nodes', search))!.body as NodeEnergy;
const byId = (e: NodeEnergy, id: string) => e.nodes.find((n) => n.nodeId === id)!;

describe('fixture GET /energy/nodes', () => {
  it.each(MOCKUP_PRESETS)(
    '%s: site total, buckets and children equal the demo data',
    async (preset) => {
      const { q, from, to } = period(preset, '&tagKey=e_act_del');
      const e = await nodeEnergy(q);
      const site = byId(e, 'site1');
      expect(site.basis).toBe('total_meter');
      close(site.total, D.energy(null, from, to, 'total'));
      // The incomer's own bucket series sums to its total and matches the demo bins one for one.
      const m01 = e.devices.find((x) => x.deviceId === MOCKUP_MAIN)!;
      close(
        m01.series.reduce((a, b) => a + (b.energyKwh ?? 0), 0),
        D.energy(MOCKUP_MAIN, from, to, 'total'),
      );
      close(m01.total, D.energy(MOCKUP_MAIN, from, to, 'total'));
      // children sum = the site's children total; unmetered = incomer - children (3-5 % loss)
      const areas = ['area-a', 'area-b', 'utilities', 'warehouse'].map((id) => byId(e, id));
      close(
        site.childrenTotal,
        areas.reduce((a, n) => a + (n.total ?? 0), 0),
      );
      close(site.unmeteredTotal, (site.total as number) - (site.childrenTotal as number));
      expect(site.unmeteredPct).toBeGreaterThan(2.9);
      expect(site.unmeteredPct).toBeLessThan(5.1);
      // an area equals the sum of its meters
      close(byId(e, 'area-b').total, D.energy(['m04', 'm05', 'm06'], from, to, 'total'));
    },
  );

  it('period boundaries and grains come from the contract periods (PKT)', async () => {
    const { q, p } = period('this_week_over_last');
    const e = await nodeEnergy(q);
    expect(e.grain).toBe('day');
    const m01 = e.devices.find((x) => x.deviceId === MOCKUP_MAIN)!;
    // buckets are Karachi days: 19:00 UTC of the previous day
    expect(m01.series[0]!.ts).toBe(new Date(p.current.from).toISOString());
    expect(m01.series[0]!.ts.endsWith('T19:00:00.000Z')).toBe(true);
    const yearly = await nodeEnergy(period('last_12m_over_prev').q);
    expect(yearly.grain).toBe('month');
  });

  it('week sum equals the matching slice of the last 30 days', async () => {
    const wk = period('this_week');
    const week = byId(await nodeEnergy(wk.q), 'site1').total as number;
    const month = (await nodeEnergy(period('last_30d').q)).devices.find(
      (d) => d.deviceId === MOCKUP_MAIN,
    )!;
    const slice = month.series
      .filter((b) => Date.parse(b.ts) >= wk.p.current.from)
      .reduce((a, b) => a + (b.energyKwh ?? 0), 0);
    close(slice, week);
  });

  it('data rules: retired meters and diagram nodes are not counted; the site is the total meter', async () => {
    const { q, from, to } = period('last_30d');
    const e = await nodeEnergy(q);
    // like the real service, the retired meter has its own device row and node total, and counts nowhere else
    expect(e.devices.find((d) => d.deviceId === 'm12')!.total).toBeGreaterThan(0);
    expect(byId(e, 'm12').total).toBeGreaterThan(0);
    expect(byId(e, 'utility')).toMatchObject({ kind: 'supply', basis: 'unmeasured', total: null });
    expect(byId(e, 'xfmr')).toMatchObject({ kind: 'transformer', basis: 'unmeasured' });
    // utilities = m07 + m08 + m09 only (the retired boiler feed adds nothing)
    close(byId(e, 'utilities').total, D.energy(['m07', 'm08', 'm09'], from, to, 'total'));
    // the site is the total meter, not meter sum + areas
    const all = e.devices.reduce((a, d) => a + (d.total ?? 0), 0);
    expect(byId(e, 'site1').total).not.toBeCloseTo(all, 0);
    expect(e.unassigned).toEqual([]);
  });

  it('device filter answers devices only; unknown device is 404; reactive tag is kvarh', async () => {
    const { q, from, to } = period('this_month');
    const one = await nodeEnergy(`${q}&deviceId=m07&deviceId=m08`);
    expect(one.nodes).toEqual([]);
    expect(one.siteId).toBeNull();
    expect(one.devices.map((d) => d.deviceId)).toEqual(['m07', 'm08']);
    expect((await ask(energyHandler, '/energy/nodes', `${q}&deviceId=zzz`))!.status).toBe(404);
    const r = await nodeEnergy(`${q}&tagKey=e_react_del`);
    expect(r.unit).toBe('kvarh');
    close(byId(r, 'site1').total, D.kvarh(null, from, to, 'total'));
  });

  it('bad range is 400; other handlers pass through', async () => {
    expect((await ask(energyHandler, '/energy/nodes', '?from=x&to=y'))!.status).toBe(400);
    expect(await ask(energyHandler, '/devices')).toBeUndefined();
  });

  it('GET /energy gives raw device buckets', async () => {
    const { q, from, to } = period('last_7d');
    const r = (await ask(energyHandler, '/energy', `${q}&deviceId=m02&tagKey=e_act_del`))!.body;
    expect(r.tags).toHaveLength(1);
    close(
      r.tags[0].series.reduce((a: number, b: { energyKwh: number }) => a + b.energyKwh, 0),
      D.energy('m02', from, to, 'total'),
    );
  });
});

describe('raw FX1 tree (incomer and areas under the transformer)', () => {
  it('/energy/nodes emits the raw parentId and still sums through the transformer', async () => {
    const e = await nodeEnergy(period('last_7d').q);
    expect(byId(e, 'm01').parentId).toBe('xfmr');
    expect(byId(e, 'area-a').parentId).toBe('xfmr');
    expect(byId(e, 'xfmr').parentId).toBe('utility');
    expect(byId(e, 'site1')).toMatchObject({ basis: 'total_meter' });
    expect(byId(e, 'site1').total).toBe(byId(e, 'm01').total);
    expect(byId(e, 'site1').childrenTotal).not.toBeNull();
  });
  it('balance of the site looks through the diagram nodes', async () => {
    const b = (await ask(balanceHandler, '/nodes/site1/energy-balance', period('last_7d').q))!.body;
    expect(b.incomer.nodeId).toBe('m01');
    expect(b.children.map((c: { nodeId: string }) => c.nodeId)).toEqual([
      'area-a',
      'area-b',
      'utilities',
      'warehouse',
    ]);
  });
  it('a retired device asked for by id answers its own data, as the real API does', async () => {
    const q = period('last_7d').q;
    const e = await nodeEnergy(`${q}&deviceId=m12`);
    expect(e.devices[0]!.series.length).toBeGreaterThan(0);
    expect(e.devices[0]!.total).toBeGreaterThan(0);
    const raw = (await ask(energyHandler, '/energy', `${q}&deviceId=m12&tagKey=e_act_del`))!.body;
    expect(raw.tags[0].series.length).toBeGreaterThan(0);
  });
});

describe('fixture GET /nodes/:id/energy-balance', () => {
  it.each(MOCKUP_PRESETS)('%s: sankey legs plus residual equal the incomer', async (preset) => {
    const { q, from, to } = period(preset);
    const b = (await ask(balanceHandler, '/nodes/site1/energy-balance', q))!.body;
    expect(b.incomer).toMatchObject({ nodeId: MOCKUP_MAIN, kind: 'meter' });
    expect(b.children.map((c: { nodeId: string }) => c.nodeId)).toEqual([
      'area-a',
      'area-b',
      'utilities',
      'warehouse',
    ]);
    for (const k of b.series) {
      const kids = k.byChild.reduce((a: number, v: number) => a + v, 0);
      close(kids, k.childrenKwh);
      close(k.incomerKwh, kids + k.residualKwh);
      expect(k.quality).toBe('good');
    }
    close(b.summary.incomerKwh, D.energy(null, from, to, 'total'));
    close(b.summary.childrenKwh + b.summary.residualKwh, b.summary.incomerKwh);
    expect(b.summary.residualPct).toBeGreaterThan(2.9);
    expect(b.summary.residualPct).toBeLessThan(5.1);
    expect(b.summary.coveredBuckets).toBe(b.summary.totalBuckets);
  });

  it('a child without a meter is the sum of its meters; retired meters are left out', async () => {
    const b = (await ask(balanceHandler, '/nodes/site1/energy-balance', period('last_7d').q))!.body;
    const util = b.children.find((c: { nodeId: string }) => c.nodeId === 'utilities');
    expect(util).toMatchObject({ kind: 'children_sum', deviceIds: ['m07', 'm08', 'm09'] });
  });

  it('a node without a total meter has no incomer, supply and transformer are ignored', async () => {
    const q = period('last_7d').q;
    const a = (await ask(balanceHandler, '/nodes/area-a/energy-balance', q))!.body;
    expect(a.incomer).toBeNull();
    expect(a.summary.quality).toBe('missing');
    expect(a.warnings[0]).toContain('no total meter');
    const s = (await ask(balanceHandler, '/nodes/site1/energy-balance', q))!.body;
    expect(s.children.map((c: { nodeId: string }) => c.nodeId)).not.toContain('utility');
    expect((await ask(balanceHandler, '/nodes/nope/energy-balance', q))!.status).toBe(404);
  });
});

describe('fixture GET /data-health', () => {
  it('site health is the demo data health, retired meters never counted', async () => {
    const h = (await ask(healthHandler, '/data-health', period('today').q))!.body;
    expect(h.pct).toBe(D.health());
    expect(h.pct).toBe(91);
    expect(h.devices).toHaveLength(11);
    expect(h.devices.map((x: { id: string }) => x.id)).not.toContain('m12');
    // 6.8 h of an open outage in the 14 h of today up to the demo data's "now"
    expect(h.devices.find((x: { id: string }) => x.id === 'm06').pct).toBeCloseTo(
      100 * (1 - 6.8 / 14),
      1,
    );
    expect(h.devices.find((x: { id: string }) => x.id === 'm06').lastGood).toBe(
      isoOf(D.allMeters().find((m) => m.id === 'm06')!.lastSeen!),
    );
  });

  it('per-meter data health over 30 days is the mockup dq: Cooling Fan B3 98.6, Loading Dock 99.7, the rest 100', async () => {
    const h = (await ask(healthHandler, '/data-health', period('last_30d').q))!.body;
    const pct = (id: string) => h.devices.find((x: { id: string }) => x.id === id).pct;
    expect(pct('m06')).toBeCloseTo(98.6, 1);
    expect(pct('m11')).toBeCloseTo(99.7, 1);
    expect(pct('m01')).toBe(100);
  });

  it('node scope, and a node with nothing to measure gives null with a reason', async () => {
    const area = (await ask(healthHandler, '/data-health', '?nodeId=area-b'))!.body;
    expect(area.devices.map((x: { id: string }) => x.id)).toEqual(['m04', 'm05', 'm06']);
    expect(area.pct).toBe(67);
    const retired = (await ask(healthHandler, '/data-health', '?nodeId=m12'))!.body;
    expect(retired).toMatchObject({ pct: null, reason: expect.stringContaining('no devices') });
    expect((await ask(healthHandler, '/data-health', '?nodeId=nope'))!.status).toBe(404);
    expect((await ask(healthHandler, '/health'))!.body).toMatchObject({ status: 'ok' });
  });
});
