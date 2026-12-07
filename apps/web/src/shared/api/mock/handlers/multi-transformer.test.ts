import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetMockHierarchy } from './hierarchy';
import { siteDayStart } from '../series';
import { mockHandlers } from './index';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-15T07:00:00Z'); // 12:00 PKT

async function call(path: string, search = '', method = 'GET', body?: unknown, ifMatch?: string) {
  const url = new URL(`http://x/api/v1${path}${search}`);
  const headers = new Headers(ifMatch ? { 'If-Match': ifMatch } : {});
  for (const h of mockHandlers) {
    const r = h({ path, url, method, body, headers });
    if (r) return { status: r.status, body: await r.json() };
  }
  return { status: 404, body: undefined };
}

// site -> supply -> tx1 (incomer mtr-10 + meter mtr-11) and tx2 (incomer mtr-12 + meter mtr-13)
const TWO_TX = {
  siteId: 'site1',
  nodes: [
    { id: 'site1', parentId: null, kind: 'site', name: 'Demo Plant', deviceId: null },
    { id: 'grid', parentId: 'site1', kind: 'supply', name: 'Supply', deviceId: null },
    { id: 'tx1', parentId: 'grid', kind: 'transformer', name: 'TX1', deviceId: null },
    { id: 'i1', parentId: 'tx1', kind: 'meter', name: 'I1', deviceId: 'mtr-10', isTotal: true },
    { id: 'm1', parentId: 'tx1', kind: 'meter', name: 'M1', deviceId: 'mtr-11' },
    { id: 'tx2', parentId: 'grid', kind: 'transformer', name: 'TX2', deviceId: null },
    { id: 'i2', parentId: 'tx2', kind: 'meter', name: 'I2', deviceId: 'mtr-12', isTotal: true },
    { id: 'm2', parentId: 'tx2', kind: 'meter', name: 'M2', deviceId: 'mtr-13' },
  ],
};

describe('mock handlers: a supply with two transformers', () => {
  beforeAll(() => vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
  afterAll(() => vi.useRealTimers());
  beforeEach(async () => {
    const put = await call('/hierarchy', '', 'PUT', TWO_TX, '1');
    expect(put.status).toBe(200);
  });
  afterEach(() => resetMockHierarchy());

  const from = siteDayStart(NOW);
  const range = `from=${new Date(from).toISOString()}&to=${new Date(from + DAY).toISOString()}`;
  const total = (nodes: { nodeId: string; total: number | null }[], id: string) =>
    nodes.find((n) => n.nodeId === id)!.total!;

  it('supply and site energy are the sum of both incomers, not the first one', async () => {
    const r = await call('/energy/nodes', `?tagKey=e_act_del&grain=day&${range}`);
    const dev = (d: string) =>
      (r.body.devices as { deviceId: string; total: number }[]).find((x) => x.deviceId === d)!
        .total;
    const incomers = dev('mtr-10') + dev('mtr-12');
    expect(dev('mtr-10')).toBeGreaterThan(0);
    expect(dev('mtr-12')).toBeGreaterThan(0);
    expect(total(r.body.nodes, 'site1')).toBeCloseTo(incomers, 2);
    expect(total(r.body.nodes, 'site1')).toBeGreaterThan(dev('mtr-10'));
    expect(r.body.nodes.find((n: { nodeId: string }) => n.nodeId === 'site1').basis).toBe(
      'total_meter',
    );
  });

  it('the balance incomer of the site is the sum of both incomers and lists everything below', async () => {
    const r = await call('/nodes/site1/energy-balance', `?tagKey=e_act_del&grain=day&${range}`);
    expect(r.status).toBe(200);
    expect(r.body.incomer.deviceIds).toEqual(['mtr-10', 'mtr-12']);
    expect(r.body.children.map((c: { nodeId: string }) => c.nodeId)).toEqual(['m1', 'm2']);
    const nodes = await call('/energy/nodes', `?tagKey=e_act_del&grain=day&${range}`);
    expect(r.body.summary.incomerKwh).toBeCloseTo(total(nodes.body.nodes, 'site1'), 2);
  });

  it('refuses to balance a supply or a transformer like the API', async () => {
    for (const id of ['grid', 'tx1']) {
      const r = await call(`/nodes/${id}/energy-balance`, `?grain=day&${range}`);
      expect(r.status).toBe(400);
    }
  });

  it('a retired incomer is never counted: its transformer falls back to its meters (owner decision 2026-12-04)', async () => {
    const doc = {
      ...TWO_TX,
      nodes: TWO_TX.nodes.map((x) => (x.id === 'i2' ? { ...x, deviceId: 'mtr-9' } : x)),
    };
    const put = await call('/hierarchy', '', 'PUT', doc, '2');
    expect(put.status).toBe(200);
    const bal = await call('/nodes/site1/energy-balance', `?tagKey=e_act_del&grain=day&${range}`);
    expect(bal.body.incomer.deviceIds).toEqual(['mtr-10', 'mtr-13']);
    const r = await call('/energy/nodes', `?tagKey=e_act_del&grain=day&${range}`);
    const dev = (d: string) =>
      (r.body.devices as { deviceId: string; total: number }[]).find((x) => x.deviceId === d)!
        .total;
    expect(total(r.body.nodes, 'site1')).toBeCloseTo(dev('mtr-10') + dev('mtr-13'), 2);
  });
});
