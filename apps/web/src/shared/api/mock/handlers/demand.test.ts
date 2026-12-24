import { describe, expect, it } from 'vitest';
import type { DemandResult } from '@qtech-ems/contracts';
import { mockHandlers } from './index';

const ask = async (search: string): Promise<DemandResult> => {
  const url = new URL(`http://x/api/v1/demand?${search}`);
  for (const h of mockHandlers) {
    const r = h({ path: '/demand', url, method: 'GET', headers: new Headers() });
    if (r) return r.json();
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

  it('one meter has a figure', async () => {
    const r = await ask(`${range}&deviceId=mtr-10`);
    expect(r.scope).toEqual({ kind: 'meter', deviceId: 'mtr-10' });
    expect(r.peak!.kw).toBeGreaterThan(0);
  });
});
