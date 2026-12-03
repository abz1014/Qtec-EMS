import { describe, expect, it } from 'vitest';
import { mockHandlers } from './index';

const ask = async (path: string, search = '') => {
  const url = new URL(`http://x/api/v1${path}${search}`);
  for (const h of mockHandlers) {
    const r = h({ path, url, method: 'GET', headers: new Headers() });
    if (r) return r.json();
  }
  return undefined;
};

describe('mock sites and data-health', () => {
  it('lists sites', async () => {
    expect(await ask('/sites')).toEqual([
      { id: 'site1', name: 'Demo Plant', timezone: 'Asia/Karachi' },
    ]);
  });

  it('data-health with a nodeId answers; an empty node gives null with a reason', async () => {
    expect(await ask('/data-health', '?nodeId=area-1')).toMatchObject({
      pct: expect.any(Number),
      devices: expect.arrayContaining([expect.objectContaining({ id: 'mtr-10' })]),
    });
    expect(await ask('/data-health', '?nodeId=area-empty')).toMatchObject({
      pct: null,
      reason: expect.stringContaining('no devices'),
    });
  });
});
