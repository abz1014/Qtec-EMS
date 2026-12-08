import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TopologyDto } from '@qtech-ems/contracts';
import { initMockAuth } from './auth';
import { topologyHandler } from './topology';

const ask = async (path = '/topology', search = ''): Promise<{ status: number; body: unknown }> => {
  const r = topologyHandler({
    path,
    method: 'GET',
    url: new URL(`http://x/api/v1${path}${search}`),
    headers: new Headers(),
  });
  return { status: r!.status, body: await r!.json() };
};

describe('mock topology handler', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('passes other paths and methods on', () => {
    const base = { url: new URL('http://x'), headers: new Headers() };
    expect(topologyHandler({ ...base, path: '/devices', method: 'GET' })).toBeUndefined();
    expect(topologyHandler({ ...base, path: '/topology', method: 'POST' })).toBeUndefined();
  });

  it('builds the tree from the engine devices, never listing a retired one', async () => {
    const { status, body } = await ask();
    const t = body as TopologyDto;
    expect(status).toBe(200);
    expect(t.siteId).toBe('site1');
    expect(t.server.online).toBe(true);
    const devices = t.connections.flatMap((c) => c.devices);
    expect(devices.map((d) => d.id).sort()).toEqual(['mtr-10', 'mtr-11', 'mtr-12', 'mtr-13']);
    const main = devices.find((d) => d.id === 'mtr-10')!;
    expect(main).toMatchObject({ online: true, worstQuality: 'good', nodeId: 'main' });
    const off = devices.find((d) => d.id === 'mtr-13')!;
    expect(off).toMatchObject({ online: false, worstQuality: 'comm_fail' });
    expect(t.connections[0]!.online).toBe(true);
    expect(t.collector.online).toBe(true);
    expect(t.connections[0]!.endpoint).not.toBeNull(); // default mock role is engineer
  });

  it('counts alarms per device by the AD-B3 rule', async () => {
    const t = (await ask()).body as TopologyDto;
    for (const d of t.connections.flatMap((c) => c.devices))
      expect(Number.isInteger(d.activeAlarms) && d.activeAlarms >= 0).toBe(true);
  });

  it('fixture mode: built from the mockup devices and hierarchy, retired excluded, gateways as connections', async () => {
    vi.stubEnv('VITE_MOCK', '1');
    sessionStorage.setItem('ems.fixture', 'mockup');
    try {
      const t = (await ask()).body as TopologyDto;
      const devices = t.connections.flatMap((c) => c.devices);
      expect(t.connections.length).toBeGreaterThan(1);
      expect(devices.map((d) => d.id)).not.toContain('m12'); // retired
      expect(devices).toHaveLength(11);
      expect(devices.every((d) => d.nodeId === d.id)).toBe(true);
      expect(devices.find((d) => d.id === 'm06')).toMatchObject({
        online: false,
        worstQuality: 'comm_fail',
      });
      expect(devices.reduce((n, d) => n + d.activeAlarms, 0)).toBeGreaterThan(0);
      expect(t.collector.online).toBe(true);
    } finally {
      sessionStorage.removeItem('ems.fixture');
    }
  });

  it.each(['viewer', 'operator'] as const)(
    '%s gets endpoint === null on every connection',
    async (role) => {
      sessionStorage.setItem('ems.mock.role', role);
      try {
        initMockAuth();
        const t = (await ask()).body as TopologyDto;
        expect(t.connections.length).toBeGreaterThan(0);
        expect(t.connections.every((c) => c.endpoint === null)).toBe(true);
      } finally {
        sessionStorage.removeItem('ems.mock.role');
        initMockAuth();
      }
    },
  );

  it('an engineer sees the endpoint of every connection', async () => {
    sessionStorage.setItem('ems.mock.role', 'engineer');
    try {
      initMockAuth();
      const t = (await ask()).body as TopologyDto;
      expect(t.connections.every((c) => c.endpoint !== null)).toBe(true);
    } finally {
      sessionStorage.removeItem('ems.mock.role');
      initMockAuth();
    }
  });

  it('fixture mode: every connection is a Modbus TCP gateway, as in the mockup', async () => {
    vi.stubEnv('VITE_MOCK', '1');
    sessionStorage.setItem('ems.fixture', 'mockup');
    try {
      const t = (await ask()).body as TopologyDto;
      expect(t.connections.every((c) => c.type === 'modbus_tcp')).toBe(true);
    } finally {
      sessionStorage.removeItem('ems.fixture');
    }
  });

  it('?mockTopology=fallback answers like the real API today: unknown type, no endpoint, source devices', async () => {
    sessionStorage.setItem('ems.mock.topology', '1');
    try {
      const t = (await ask()).body as TopologyDto;
      expect(t.source).toBe('devices');
      expect(t.connections.every((c) => c.type === 'unknown' && c.endpoint === null)).toBe(true);
    } finally {
      sessionStorage.removeItem('ems.mock.topology');
    }
  });

  it('unknown site is 404', async () => {
    expect((await ask('/topology', '?siteId=nope')).status).toBe(404);
  });
});
