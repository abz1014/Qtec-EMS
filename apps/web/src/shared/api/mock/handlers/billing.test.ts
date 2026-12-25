import type { Role, SiteSettings, UtilityBillingResponse } from '@qtech-ems/contracts';
import { beforeEach, describe, expect, it } from 'vitest';
import { initMockAuth } from './auth';
import { billingHandler, bumpMockBillingRevision, resetMockBilling } from './billing';
import { resetMockSettings, settingsHandler } from './settings';

const as = (role: Role) => {
  window.history.replaceState(null, '', `/?mockRole=${role}`);
  initMockAuth();
};
const call = async (method: string, rest = '', body?: unknown, site = 'site1') => {
  const path = `/billing/sites/${site}${rest}`;
  const url = new URL(`http://x${path}`);
  const r = billingHandler({
    path: url.pathname,
    url,
    method,
    body,
    headers: new Headers(),
  })!;
  return {
    status: r.status,
    body: (await r.json()) as UtilityBillingResponse & { message: string },
  };
};
const C = '/connections/conn-1';

beforeEach(() => {
  sessionStorage.clear();
  resetMockSettings();
  resetMockBilling();
  as('admin');
});

describe('billing mock', () => {
  it('starts as an upgraded site: one connection, day 1, the contract MDI as sanctioned load', async () => {
    const { body } = await call('GET');
    expect(body.connections).toHaveLength(1);
    expect(body.connections[0]).toMatchObject({ billingDay: 1, sanctionedLoadKw: 750 });
    expect(body.connections[0]!.incomerDeviceIds).toEqual(['mtr-10']);
    expect(body.unassignedDeviceIds).toEqual([]);
  });

  it('gives the settings the sanctioned load of the only connection', async () => {
    const mdi = async () => {
      const path = '/settings/site/site1';
      const r = settingsHandler({
        path,
        url: new URL(`http://x${path}`),
        method: 'GET',
        body: undefined,
        headers: new Headers(),
      })!;
      return ((await r.json()) as SiteSettings).contractMdiKw;
    };
    await call('POST', `${C}/sanctioned-loads`, { revision: 1, startDate: '2020-01-01', kw: 900 });
    expect(await mdi()).toBe(900);
    await call('POST', '/connections', { name: 'Second' });
    await call('POST', `${C}/sanctioned-loads`, { revision: 2, startDate: '2021-01-01', kw: 1200 });
    expect(await mdi()).toBe(900);
  });

  it('stores the demand choice, keeps it when left out, and refuses another', async () => {
    const put = (revision: number, demandCombination?: string) =>
      call('PUT', C, {
        revision,
        name: 'A',
        billingDay: null,
        ...(demandCombination && { demandCombination }),
      });
    const first = await put(1, 'separatePeaks');
    expect(first.body.connections[0]).toMatchObject({ demandCombination: 'separatePeaks' });
    const kept = await put(2);
    expect(kept.body.connections[0]).toMatchObject({ demandCombination: 'separatePeaks' });
    expect((await put(3, 'sum')).status).toBe(400);
  });

  it('lets an engineer change bill dates only, and a viewer nothing', async () => {
    as('engineer');
    expect((await call('POST', `${C}/bill-dates`, { date: '2026-12-05' })).status).toBe(200);
    expect((await call('POST', '/connections', { name: 'B' })).status).toBe(403);
    expect(
      (await call('POST', `${C}/sanctioned-loads`, { revision: 2, startDate: null, kw: 1 })).status,
    ).toBe(403);
    as('viewer');
    expect((await call('POST', `${C}/bill-dates`, { date: '2027-01-05' })).status).toBe(403);
    expect((await call('GET')).status).toBe(200);
  });

  it('refuses bad input with 400 and unknown things with 404', async () => {
    expect((await call('POST', `${C}/bill-dates`, { date: '2026-02-30' })).status).toBe(400);
    expect((await call('PUT', C, { revision: 1, name: '', billingDay: 40 })).status).toBe(400);
    expect((await call('DELETE', `${C}/bill-dates/2026-01-01`)).status).toBe(404);
    expect((await call('GET', '', undefined, 'nope')).status).toBe(404);
  });

  it('answers 409 to a stale revision, a taken name, date or meter, and the last delete', async () => {
    bumpMockBillingRevision();
    const stale = await call('PUT', C, { revision: 1, name: 'A', billingDay: null });
    expect(stale.status).toBe(409);
    expect(stale.body.message).toMatch(/Somebody else/);
    expect((await call('DELETE', `${C}?revision=1`)).status).toBe(409);
    expect((await call('DELETE', `${C}/sanctioned-loads/load-1?revision=1`)).status).toBe(409);
    expect((await call('DELETE', C)).status).toBe(400);
    await call('POST', `${C}/bill-dates`, { date: '2026-12-05' });
    expect((await call('POST', `${C}/bill-dates`, { date: '2026-12-05' })).status).toBe(409);
    expect((await call('POST', '/connections', { name: 'utility CONNECTION' })).status).toBe(409);
  });

  it('with two connections reports the unassigned meter and keeps a meter on one bill', async () => {
    const added = await call('POST', '/connections', { name: 'Second' });
    const second = added.body.connections[1]!;
    expect(added.body.unassignedDeviceIds).toEqual(['mtr-10']);
    const put = (id: string, revision: number) =>
      call('PUT', `/connections/${id}/incomers`, { revision, deviceIds: ['mtr-10'] });
    expect((await put('conn-1', 1)).body.unassignedDeviceIds).toEqual([]);
    expect((await put(second.id, second.revision)).status).toBe(409);
    // a connection with meters on it stays
    const kept = await call('DELETE', `${C}?revision=2`);
    expect(kept.status).toBe(409);
    expect(kept.body.message).toContain('still has meters assigned (');
    expect(
      (await call('DELETE', `/connections/${second.id}?revision=${second.revision}`)).body
        .connections,
    ).toHaveLength(1);
  });
});
