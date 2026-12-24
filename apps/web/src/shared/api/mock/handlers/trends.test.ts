import { phaseUnbalancePct } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import * as engine from '../engine';
import { hierarchyHandler, mockHierarchy } from './hierarchy';
import { trendsHandler } from './trends';

const call = async (path: string, qs: Record<string, string>) => {
  const url = new URL(`http://x/api/v1${path}`);
  for (const [k, v] of Object.entries(qs)) url.searchParams.set(k, v);
  const res = trendsHandler({ path, url, method: 'GET', headers: new Headers() })!;
  return { status: res.status, body: await res.json() };
};

const to = Date.UTC(2025, 2, 10, 12);
const range = { from: new Date(to - 6 * 3_600_000).toISOString(), to: new Date(to).toISOString() };
const dev = () => engine.listDevices()[0]!.id;

describe('mock GET /trends', () => {
  it('is deterministic and shares one resolution', async () => {
    const d = dev();
    const a = await call('/trends', { series: `${d}:p_total,${d}:v_an:right`, ...range });
    const b = await call('/trends', { series: `${d}:p_total,${d}:v_an:right`, ...range });
    expect(a.status).toBe(200);
    expect(a.body).toEqual(b.body);
    expect(a.body.resolution).toBe('1m');
    expect(a.body.series).toHaveLength(2);
    expect(a.body.series[1].axis).toBe('right');
    expect(a.body.series[0].points.length).toBeGreaterThan(300);
  });

  it('gives per-series not_found and 400 for a bad list', async () => {
    const d = dev();
    const r = await call('/trends', {
      series: `nope:p_total,${d}:zzz,node:ghost:p_total`,
      ...range,
    });
    expect(r.body.series.map((s: { error: string }) => s.error)).toEqual([
      'not_found',
      'not_found',
      'not_found',
    ]);
    expect((await call('/trends', { series: 'x', ...range })).status).toBe(400);
  });

  it('computes virtual unbalance from the phase averages', async () => {
    const d = dev();
    const u = await call('/trends', { series: `${d}:~v_unbalance`, ...range });
    const ph = ['v_an', 'v_bn', 'v_cn'].map((k) =>
      engine.trend(d, k, to - 6 * 3_600_000, to, 2000)!,
    );
    const i = 100;
    expect(u.body.series[0].unit).toBe('%');
    expect(u.body.series[0].points[i].avg).toBeCloseTo(
      phaseUnbalancePct(ph.map((t) => t.points[i]!.avg))!,
      10,
    );
  });
});

describe('mock GET /trends on a node with no Total meter directly below it', () => {
  it('reads the incomer below the site, as the real API does', async () => {
    const r = await call('/trends', {
      series: 'node:site1:p_total,node:site1:i_a,mtr-10:p_total,mtr-10:i_a',
      ...range,
    });
    const [p, i, mainP, mainI] = r.body.series;
    expect(p.error).toBeUndefined();
    expect(p.deviceId).toBe('mtr-10');
    expect(p.points).toEqual(mainP.points);
    expect(i.points).toEqual(mainI.points);
    expect(p.points.some((x: { avg: number | null }) => (x.avg ?? 0) > 0)).toBe(true);
  });

  it('reads the one incomer for voltage and power factor too (owner 2026-12-18)', async () => {
    const r = await call('/trends', {
      series: 'node:site1:v_an,node:site1:pf_total,mtr-10:v_an,mtr-10:pf_total,node:grid:v_an',
      ...range,
    });
    const [v, pf, mainV, mainPf, grid] = r.body.series;
    expect([v.deviceId, pf.deviceId]).toEqual(['mtr-10', 'mtr-10']);
    expect(v.points).toEqual(mainV.points);
    expect(pf.points).toEqual(mainPf.points);
    // only the site: a supply node is as before
    expect(grid.error).toBe('no_total_meter');
  });
});

describe('mock GET /trends with two incomers', () => {
  it('adds them up bucket by bucket', async () => {
    const node = (id: string, parentId: string | null, kind: string, deviceId: string | null) => ({
      id,
      parentId,
      kind,
      name: id,
      deviceId,
      isTotal: kind === 'meter',
    });
    const rev = mockHierarchy().revision;
    const put = hierarchyHandler({
      path: '/hierarchy',
      url: new URL('http://x/api/v1/hierarchy'),
      method: 'PUT',
      headers: new Headers({ 'If-Match': `"${rev}"` }),
      body: {
        siteId: 'site1',
        nodes: [
          node('site1', null, 'site', null),
          node('grid', 'site1', 'supply', null),
          node('tx1', 'grid', 'transformer', null),
          node('tx2', 'grid', 'transformer', null),
          node('in1', 'tx1', 'meter', 'mtr-10'),
          node('in2', 'tx2', 'meter', 'mtr-11'),
        ],
      },
    })!;
    expect(put.status).toBe(200);
    const r = await call('/trends', {
      series: 'node:site1:p_total,mtr-10:p_total,mtr-11:p_total',
      ...range,
    });
    const [sum, a, b] = r.body.series;
    expect(sum.note).toBe('sum of 2 meters');
    expect(sum.points).toHaveLength(a.points.length);
    const k = 100;
    expect(sum.points[k].avg).toBeCloseTo(a.points[k].avg + b.points[k].avg, 10);
    const pf = await call('/trends', { series: 'node:site1:pf_total', ...range });
    expect(pf.body.series[0].error).toBe('no_total_meter');
  });
});

describe('mock GET /devices/:id/stats', () => {
  it('returns min, max, timestamps and average within the range', async () => {
    const d = dev();
    const r = await call(`/devices/${d}/stats`, { keys: 'p_total,e_act_del,zzz', ...range });
    expect(r.status).toBe(200);
    const [p, e, z] = r.body.stats;
    expect(p.min).toBeLessThanOrEqual(p.avg);
    expect(p.max).toBeGreaterThanOrEqual(p.avg);
    expect(Date.parse(p.minAt) % 60_000).toBe(0);
    expect(Date.parse(p.maxAt)).toBeGreaterThanOrEqual(to - 6 * 3_600_000);
    expect(e.error).toBe('not_analog');
    expect(z.error).toBe('not_found');
    expect((await call('/devices/zzz/stats', { keys: 'p_total', ...range })).status).toBe(404);
  });
});
