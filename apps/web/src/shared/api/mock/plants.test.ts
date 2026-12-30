import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { plantOf, readPlant, type PlantId } from './plants';

afterEach(() => sessionStorage.clear());

describe('readPlant', () => {
  it('takes the parameter and remembers it for the tab', () => {
    expect(readPlant('?plant=20', true, undefined)).toBe('20');
    expect(sessionStorage.getItem('ems.plant')).toBe('20');
    expect(readPlant('', true, undefined)).toBe('20');
    expect(readPlant('?plant=30', true, undefined)).toBe('30');
    expect(readPlant('?plant=image', true, undefined)).toBe('image');
  });
  it('is none by default and for an unknown value', () => {
    expect(readPlant('', true, undefined)).toBeNull();
    expect(readPlant('?plant=40', true, undefined)).toBeNull();
    expect(readPlant('', true, 'other')).toBeNull();
  });
  it('?plant=off clears it, and wins over the preset also after the query is gone', () => {
    readPlant('?plant=20', true, undefined);
    expect(readPlant('?plant=off', true, '30')).toBeNull();
    expect(readPlant('', true, '30')).toBeNull();
  });
  it('takes the preset when neither parameter nor tab says one', () => {
    expect(readPlant('', true, '30')).toBe('30');
    expect(readPlant('?plant=image', true, '30')).toBe('image');
    expect(readPlant('', true, '30')).toBe('image');
  });
  it('is never on outside a mock build', () => {
    expect(readPlant('?plant=20', false, '30')).toBeNull();
    expect(sessionStorage.getItem('ems.plant')).toBeNull();
  });
});

describe.each([
  ['image', 7],
  ['20', 20],
  ['30', 30],
] as [PlantId, number][])('practice plant %s', (id, count) => {
  const { meters, nodes } = plantOf(id);

  it(`has ${count} meters with unique ids`, () => {
    expect(meters).toHaveLength(count);
    expect(new Set(meters.map((m) => m.unit)).size).toBe(count);
    expect(new Set(nodes.map((n) => n.id)).size).toBe(nodes.length);
  });

  it('names every breaker: the three sources, then each area and load, none on a main meter', () => {
    const names = nodes.map((n) => [n.id, n.breakerName] as const);
    expect(names.filter(([, q]) => q).map(([node]) => node)).toEqual(
      nodes
        .filter(
          (n) =>
            ['transformer', 'area'].includes(n.kind) ||
            (n.kind === 'supply' && n.id !== 'grid') ||
            (n.kind === 'meter' && !n.isTotal),
        )
        .map((n) => n.id),
    );
    expect(new Set(names.flatMap(([, q]) => (q ? [q] : []))).size).toBe(
      names.filter(([, q]) => q).length,
    );
  });

  it('has a tree and meters that agree', () => {
    const placed = nodes.filter((n) => n.deviceId !== null);
    expect(placed.map((n) => [n.deviceId, n.name])).toEqual(
      meters.map((m) => [`mtr-${m.unit}`, m.name]),
    );
    const ids = new Set(nodes.map((n) => n.id));
    for (const n of nodes)
      if (n.parentId === null) expect(n.kind).toBe('site');
      else expect(ids.has(n.parentId), n.id).toBe(true);
  });
});

describe.each(['image', '20', '30'] as PlantId[])('the mock running plant %s', (id) => {
  const NOW = Date.parse('2026-12-29T11:30:00Z');
  /** Shift B started at 14:00 in Karachi. */
  const START = Date.parse('2026-12-29T09:00:00Z');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.stubEnv('VITE_MOCK', '1');
    vi.stubEnv('VITE_PLANT', id);
    vi.resetModules();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('gives each online meter the energy of the running shift', async () => {
    const { energyHandler } = await import('./handlers/energy');
    const url = new URL('http://x/energy/nodes?siteId=site1&tagKey=e_act_del&grain=hour');
    url.searchParams.set('from', new Date(START).toISOString());
    url.searchParams.set('to', new Date(START + 8 * 3_600_000).toISOString());
    const res = energyHandler({
      path: '/energy/nodes',
      method: 'GET',
      url,
      body: undefined,
      headers: new Headers(),
    })!;
    const body = (await res.json()) as { devices: { deviceId: string; total: number | null }[] };
    const byId = new Map(body.devices.map((d) => [d.deviceId, d.total]));
    for (const m of plantOf(id).meters.filter((m) => m.online)) {
      const kwh = byId.get(`mtr-${m.unit}`)!;
      // 2.5 hours at the meter's load, within the 0.4 % the mock moves it
      expect(Math.abs(kwh - m.kw * 2.5), m.name).toBeLessThanOrEqual(m.kw * 2.5 * 0.005);
    }
  });

  it('answers GET /hierarchy with the breaker names', async () => {
    const { mockHierarchy } = await import('./handlers/hierarchy');
    const got = mockHierarchy().nodes as { id: string; breakerName?: string }[];
    const names = (l: { id: string; breakerName?: string }[]) =>
      Object.fromEntries(l.flatMap((n) => (n.breakerName ? [[n.id, n.breakerName]] : [])));
    expect(names(got)).toEqual(names(plantOf(id).nodes));
  });

  it('gives a meter with 0 kW 0 A, and no reading is NaN', async () => {
    const engine = await import('./engine');
    const meters = plantOf(id).meters;
    expect(engine.listDevices()).toHaveLength(meters.length);
    const idle = meters.filter((m) => m.kw === 0);
    expect(idle.map((m) => m.name)).toEqual(['Generator']);
    for (const m of meters.filter((m) => m.online)) {
      const values = engine.latest(`mtr-${m.unit}`)!.values;
      for (const v of values)
        if (v.value !== null) expect(Number.isFinite(v.value), `${m.name} ${v.key}`).toBe(true);
      const of = (key: string) => values.find((v) => v.key === key)!.value;
      if (m.kw === 0) expect([of('p_total'), of('i_avg')]).toEqual([0, 0]);
      else expect(of('i_avg')).toBeGreaterThan(0);
    }
  });
});
