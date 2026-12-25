import { describe, expect, it } from 'vitest';
import type { DemandResult } from '@qtech-ems/contracts';
import { mockHierarchy } from './hierarchy';
import { mockHandlers } from './index';
import { resetMockSettings } from './settings';

const ask = async (search: string): Promise<DemandResult> => {
  const url = new URL(`http://x/api/v1/demand?${search}`);
  for (const h of mockHandlers) {
    const r = h({ path: '/demand', url, method: 'GET', headers: new Headers() });
    if (r) return r.json();
  }
  throw new Error('no handler');
};
const status = (search: string): number => {
  const url = new URL(`http://x/api/v1/demand?${search}`);
  for (const h of mockHandlers) {
    const r = h({ path: '/demand', url, method: 'GET', headers: new Headers() });
    if (r) return r.status;
  }
  throw new Error('no handler');
};
const putSettings = (body: object) => {
  const url = new URL('http://x/api/v1/settings/site/site1');
  for (const h of mockHandlers) {
    const r = h({ path: url.pathname.slice(7), url, method: 'PUT', body, headers: new Headers() });
    if (r) return r.status;
  }
  throw new Error('no handler');
};

describe('mock GET /demand', () => {
  const to = new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000);
  const from = new Date(to.getTime() - 86_400_000);
  const range = `from=${from.toISOString()}&to=${to.toISOString()}`;

  it('answers the shape of the API: intervals, series and buckets', async () => {
    const r = await ask(`${range}&series=true&by=day`);
    expect(r.scope).toEqual({ kind: 'site' });
    expect(r.intervals.total).toBe(48);
    expect(r.series).toHaveLength(48);
    expect(r.buckets!.length).toBeGreaterThan(0);
  });

  it('refuses what the server refuses', () => {
    const long = `from=${new Date(to.getTime() - 401 * 86_400_000).toISOString()}&to=${to.toISOString()}`;
    const month = `from=${new Date(to.getTime() - 33 * 86_400_000).toISOString()}&to=${to.toISOString()}`;
    for (const bad of [
      long,
      `${month}&series=true`,
      `${range}&by=week`,
      `${range}&cuts=${from.toISOString()}`,
      `${range}&cuts=${to.toISOString()},${from.toISOString()}`,
      `${range}&cuts=x,y`,
      `${range}&nodeId=a&deviceId=b`,
    ])
      expect(status(bad), bad).toBe(400);
    expect(status(`${range}&deviceId=nope`)).toBe(404);
    expect(status(`${range}&nodeId=nope`)).toBe(404);
  });

  it("uses the site's interval and method, and calls a meter node a meter", async () => {
    try {
      expect(putSettings({ demandIntervalMin: 15 })).toBe(200);
      const r = await ask(range);
      expect(r.setup.intervalMin).toBe(15);
      expect(r.intervals.total).toBe(96);
    } finally {
      resetMockSettings();
    }
    const node = mockHierarchy().nodes.find((n) => n.kind === 'meter' && n.deviceId)!;
    expect((await ask(`${range}&nodeId=${node.id}`)).scope).toEqual({
      kind: 'meter',
      deviceId: node.deviceId,
    });
  });

  it('one meter has a figure', async () => {
    const r = await ask(`${range}&deviceId=mtr-10`);
    expect(r.scope).toEqual({ kind: 'meter', deviceId: 'mtr-10' });
    expect(r.peak!.kw).toBeGreaterThan(0);
  });
});
