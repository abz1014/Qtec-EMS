import { describe, expect, it } from 'vitest';
import type { TrendBatchResponse } from '@qtech-ems/contracts';
import { getMockupData } from '../demo-data';
import { ask, period } from './testUtil';
import { trendsHandler } from './trends';
import { isoOf } from './fxCommon';

const D = getMockupData();
const close = (a: number | null, b: number, tol = 1e-6) => {
  expect(a).not.toBeNull();
  expect(Math.abs((a as number) - b)).toBeLessThanOrEqual(tol * Math.max(1, Math.abs(b)));
};
const batch = async (series: string, search: string) =>
  (await ask(trendsHandler, '/trends', `${search}&series=${encodeURIComponent(series)}`))!
    .body as TrendBatchResponse;
const range = (preset: Parameters<typeof period>[0]) => period(preset);

describe('fixture GET /trends', () => {
  it('p_total of the incomer per hour equals the demo kWh and peak demand', async () => {
    const { q, from, to } = range('last_7d');
    const r = await batch('node:site1:p_total', q);
    expect(r.resolution).toBe('1h');
    const s = r.series[0]!;
    expect(s).toMatchObject({ unit: 'kW', source: { kind: 'node', id: 'site1' } });
    const e = D.energy(null, from, to, 'hour').filter((b) => b.v !== null);
    const pk = D.peakDemand(null, from, to, 'hour').filter((b) => b.v !== null);
    expect(s.points).toHaveLength(e.length);
    s.points.forEach((p, i) => {
      expect(p.ts).toBe(isoOf(e[i]!.t));
      close(p.avg, e[i]!.v!);
      close(p.max, pk[i]!.v!);
      expect(p.nGood).toBeGreaterThan(0);
    });
  });

  it('short ranges answer per minute, maxPoints steps back to hours', async () => {
    const to = new Date(Date.UTC(2026, 11, 3, 9)).toISOString();
    const from = new Date(Date.UTC(2026, 11, 3, 6)).toISOString();
    const q = `?from=${from}&to=${to}`;
    const r = await batch('dev:m02:p_total', q);
    expect(r.resolution).toBe('1m');
    expect(r.series[0]!.points).toHaveLength(180);
    const h = await batch('dev:m02:p_total', `${q}&maxPoints=100`);
    expect(h.resolution).toBe('1h');
    expect(h.series[0]!.points).toHaveLength(3);
  });

  it('electrical tags are consistent: kVA, power factor, phase voltage and unbalance', async () => {
    const { q } = range('last_7d');
    const r = await batch(
      'm02:p_total,m02:q_total,m02:s_total,m02:pf_total,m02:v_an,m02:i_avg,m02:freq,m02:~v_unbalance,m02:~i_unbalance',
      q,
    );
    const [p, qq, s, pf, v, i, f, vu, iu] = r.series.map((x) => x.points);
    for (let k = 0; k < p!.length; k += 37) {
      close(s![k]!.avg, Math.hypot(p![k]!.avg!, qq![k]!.avg!));
      close(pf![k]!.avg, p![k]!.avg! / s![k]!.avg!);
      expect(v![k]!.avg).toBeGreaterThan(220);
      expect(v![k]!.avg).toBeLessThan(240);
      expect(f![k]!.avg).toBeGreaterThan(49.9);
      expect(i![k]!.avg).toBeGreaterThan(0);
      expect(vu![k]!.avg).toBeGreaterThanOrEqual(0);
      expect(iu![k]!.avg).toBeGreaterThanOrEqual(0);
    }
    expect(r.series[7]).toMatchObject({ unit: '%' });
    expect(r.series[4]).toMatchObject({ unit: 'V' });
  });

  it('per-series errors: unknown, no total meter, retired, unknown tag, supply and transformer', async () => {
    const { q } = range('last_7d');
    const r = await batch(
      'dev:zzz:p_total,node:area-a:p_total,node:utility:p_total,node:xfmr:p_total,dev:m12:p_total,node:nope:p_total,dev:m02:nope',
      q,
    );
    expect(r.series.map((s) => s.error)).toEqual([
      'not_found',
      'no_total_meter',
      'no_total_meter',
      'no_total_meter',
      'not_found',
      'not_found',
      'not_found',
    ]);
    expect(r.series.every((s) => s.points.length === 0)).toBe(true);
    expect((await ask(trendsHandler, '/trends', `${q}&series=`))!.status).toBe(400);
  });

  it('a node reads its Total meter; a meter node reads its device', async () => {
    const { q } = range('last_7d');
    const a = await batch('node:site1:p_total', q);
    const b = await batch('dev:m01:p_total', q);
    expect(a.series[0]!.points).toEqual(b.series[0]!.points);
    const m = await batch('node:m07:p_total', q);
    expect(m.series[0]!.error).toBeUndefined();
  });

  it('an offline meter has no points after it was lost; its history is there before', async () => {
    const { q } = range('today');
    const r = await batch('dev:m06:p_total,dev:m05:p_total', q);
    const [off, on] = r.series.map((s) => s.points);
    expect(off!.length).toBeLessThan(on!.length);
    const lost = Date.parse(isoOf(D.NOW - 6.8 * 3_600_000));
    expect(off!.every((p) => Date.parse(p.ts) < lost)).toBe(true);
  });
});

describe('fixture GET /devices/:id/stats', () => {
  it('monthly peak demand equals the demo peakDemand with its timestamp', async () => {
    const { q, from, to } = range('this_month');
    const r = (await ask(trendsHandler, '/devices/m01/stats', `${q}&keys=p_total,p_dmd_present`))!
      .body;
    const want = D.peakDemand(null, from, to, 'total');
    for (const st of r.stats) {
      close(st.max, want.v!);
      expect(st.maxAt).toBe(isoOf(want.at!));
      expect(st.min).toBeLessThan(st.avg);
      expect(st.avg).toBeLessThan(st.max);
      expect(st.unit).toBe('kW');
    }
    expect(r.resolution).toBe('1h');
  });

  it('errors per key, 404 for an unknown device, 400 without keys', async () => {
    const { q } = range('last_7d');
    const r = (await ask(trendsHandler, '/devices/m02/stats', `${q}&keys=e_act_del,nope,v_an`))!
      .body;
    expect(r.stats.map((s: { error?: string }) => s.error)).toEqual([
      'not_analog',
      'not_found',
      undefined,
    ]);
    expect((await ask(trendsHandler, '/devices/zzz/stats', `${q}&keys=v_an`))!.status).toBe(404);
    expect((await ask(trendsHandler, '/devices/m02/stats', q))!.status).toBe(400);
    const retired = (await ask(trendsHandler, '/devices/m12/stats', `${q}&keys=v_an`))!;
    expect(retired.body.stats[0].error).toBe('not_found');
  });

  it('single-tag trend and pass-through', async () => {
    const { q } = range('last_7d');
    const t = (await ask(trendsHandler, '/devices/m02/tags/p_total/trend', q))!.body;
    expect(t).toMatchObject({ deviceId: 'm02', tagKey: 'p_total', unit: 'kW', resolution: '1h' });
    expect(t.points.length).toBeGreaterThan(100);
    expect(await ask(trendsHandler, '/devices/m02')).toBeUndefined();
    expect(await ask(trendsHandler, '/trends', q, 'POST')).toBeUndefined();
  });
});
