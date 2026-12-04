import { phaseUnbalancePct } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import * as engine from '../engine';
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
