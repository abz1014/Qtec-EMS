/* eslint-disable @typescript-eslint/no-explicit-any */
import { AlarmsService } from './alarms.service';
import { ScopeResolver } from './scope-resolver';

const rec = (kind: string, priority = 'high') => ({
  id: kind,
  siteId: 's1',
  ruleId: null,
  ruleRevision: 1,
  kind,
  level: '',
  category: 'power_quality',
  deviceId: 'm1',
  tagKey: null,
  priority,
  state: 'active',
  ackState: 'active_unacked',
  startedAt: new Date(),
  lastPickupAt: new Date(),
  lastPickupKey: new Date().toISOString(),
  clearedAt: null,
  lastValue: 1,
  setpoint: 1,
  unit: '',
  direction: 'high',
  detail: {},
  extremeValue: 1,
  extremeAt: null,
  extremePhase: null,
  acknowledgedAt: null,
  acknowledgedBy: null,
  ackNote: null,
  shelvedUntil: null,
  shelvedBy: null,
  shelveNote: null,
  suppressed: false,
  incidentId: null,
  chattering: false,
  revision: 1,
});

describe('W5 alarm endpoints', () => {
  const list = jest.fn(async (_site: string, _f: unknown) => ({ items: [], next: null }));
  const svc = new AlarmsService(
    {
      listActive: async () => [
        rec('voltage_ln'),
        rec('threshold'),
        rec('system'),
        rec('comm_loss', 'info'),
      ],
      list,
    } as never,
    {} as never,
    {} as never,
    { resolveSite: async () => 's1' } as never,
    {} as never,
    {} as never,
  );
  it('/alarms/active shows W5 kinds only, without info alarms', async () => {
    const r = await svc.activeW5(undefined);
    expect(r.items.map((i) => i.kind)).toEqual(['voltage_ln']);
    expect(r.counts).toEqual({ high: 1, medium: 0, low: 0, unacknowledged: 1 });
  });
  it('/alarms/history restricts the kinds to the W5 list', async () => {
    await svc.historyW5({ siteId: 's1' }, 50, undefined);
    expect(list.mock.calls[0]![1]).toMatchObject({
      kind: ['voltage_ln', 'frequency', 'power_factor', 'demand_mdi', 'comm_loss'],
    });
  });
});

describe('covering incomers (demand sum)', () => {
  const node = (id: string, parentId: string | null, kind: string, over = {}) => ({
    id,
    parentId,
    kind,
    name: id,
    deviceId: null,
    isTotal: false,
    sortOrder: 0,
    path: `/${id}/`,
    depth: 0,
    ...over,
  });
  const dir = (nodes: ReturnType<typeof node>[], enabled = ['inc']) =>
    ({
      siteId: 's1',
      nodes,
      nodeById: new Map(nodes.map((n) => [n.id, n])),
      nodeByDevice: new Map(),
      devices: new Map(enabled.map((id) => [id, { id, name: id, enabled: true }])),
      enabledIds: enabled,
      retiredIds: [],
      loadedAt: 0,
    }) as never;
  const r = new ScopeResolver({} as never, {} as never);
  it('finds the incomer below site > supply > transformer', () => {
    const d = dir([
      node('site', null, 'site'),
      node('sup', 'site', 'supply'),
      node('tr', 'sup', 'transformer'),
      node('in', 'tr', 'meter', { deviceId: 'inc', isTotal: true }),
    ]);
    expect(r.coveringTotals(d, null)).toEqual(['inc']);
  });
  it('is empty without an incomer', () => {
    expect(
      r.coveringTotals(dir([node('site', null, 'site'), node('a', 'site', 'area')]), null),
    ).toEqual([]);
  });
  it('sums two transformers and no site total', () => {
    const two = dir(
      [
        node('site', null, 'site'),
        node('sup', 'site', 'supply'),
        node('t1', 'sup', 'transformer'),
        node('t2', 'sup', 'transformer'),
        node('i1', 't1', 'meter', { deviceId: 'inc', isTotal: true }),
        node('i2', 't2', 'meter', { deviceId: 'inc2', isTotal: true }),
      ],
      ['inc', 'inc2'],
    );
    expect(r.coveringTotals(two, null)).toEqual(['inc', 'inc2']);
    expect(r.coveringTotals(two, 'sup')).toEqual(['inc', 'inc2']);
    expect(r.coveringTotals(two, 't1')).toEqual(['inc']);
  });
  it('counts a nested total once: the node own Total wins over the incomers below it', () => {
    const d = dir(
      [
        node('site', null, 'site'),
        node('tot', 'site', 'meter', { deviceId: 'main', isTotal: true }),
        node('t1', 'site', 'transformer'),
        node('i1', 't1', 'meter', { deviceId: 'inc', isTotal: true }),
      ],
      ['main', 'inc'],
    );
    expect(r.coveringTotals(d, null)).toEqual(['main']);
    // the same incomer reached twice (area with its own Total under a transformer) is one entry
    const nested = dir(
      [
        node('site', null, 'site'),
        node('t1', 'site', 'transformer'),
        node('i1', 't1', 'meter', { deviceId: 'inc', isTotal: true }),
        node('a', 't1', 'area'),
        node('at', 'a', 'meter', { deviceId: 'area', isTotal: true }),
      ],
      ['inc', 'area'],
    );
    expect(r.coveringTotals(nested, null)).toEqual(['inc']);
  });
  it('leaves a retired incomer out', () => {
    const nodes = [
      node('site', null, 'site'),
      node('t1', 'site', 'transformer'),
      node('t2', 'site', 'transformer'),
      node('i1', 't1', 'meter', { deviceId: 'inc', isTotal: true }),
      node('i2', 't2', 'meter', { deviceId: 'inc2', isTotal: true }),
    ];
    const d = { ...(dir(nodes, ['inc']) as object), retiredIds: ['inc2'] } as never;
    expect(r.coveringTotals(d, null)).toEqual(['inc']);
  });
  it('a single direct Total behaves as before', () => {
    const d = dir([
      node('site', null, 'site'),
      node('a', 'site', 'meter', { deviceId: 'inc', isTotal: true }),
    ]);
    expect(r.coveringTotals(d, null)).toEqual(['inc']);
    expect(r.demandSources(d, null, undefined)).toEqual({ ids: ['inc'], mode: 'sum' });
  });
  it('a pinned meter must exist, be enabled and sit under the node; no fallback to the sum', () => {
    const nodes = [
      node('site', null, 'site'),
      node('t1', 'site', 'transformer'),
      node('t2', 'site', 'transformer'),
      node('i1', 't1', 'meter', { deviceId: 'inc', isTotal: true, path: '/site/t1/i1/' }),
      node('i2', 't2', 'meter', { deviceId: 'inc2', isTotal: true, path: '/site/t2/i2/' }),
    ].map((n, k) => ({ ...n, path: n.path === `/${n.id}/` ? `/${n.id}/` : n.path, k }));
    const d = dir(nodes as never, ['inc', 'inc2']);
    expect(r.demandSources(d, null, { mode: 'meter', deviceId: 'inc2' })).toEqual({
      ids: ['inc2'],
      mode: 'meter',
    });
    expect(r.demandSources(d, null, { mode: 'meter', deviceId: 'ghost' }).unresolved).toMatch(
      /does not exist/,
    );
    const retired = {
      ...(d as object),
      devices: new Map([
        ['inc', { id: 'inc', enabled: true }],
        ['inc2', { id: 'inc2', enabled: false }],
      ]),
    } as never;
    expect(r.demandSources(retired, null, { mode: 'meter', deviceId: 'inc2' })).toMatchObject({
      ids: [],
      unresolved: expect.stringMatching(/retired/),
    });
  });
});

describe('stored occurrence counts', () => {
  it('limits the count query to the devices on the page', async () => {
    const occurrenceCounts = jest.fn(async (_s: string, _o: unknown) => new Map([['|m1|', 4]]));
    const svc = new AlarmsService(
      { occurrenceCounts, pickupCounts: async () => new Map() } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        liveOf: () => undefined,
        names: () => ({ deviceName: () => null, nodePath: () => null, knownDevice: () => true }),
      } as never,
    );
    const [dto] = await (svc as any).toDtos('s1', [rec('threshold'), rec('frequency')]);
    expect(occurrenceCounts).toHaveBeenCalledWith('s1', { deviceIds: ['m1'] });
    expect(dto.occurrences).toBe(4);
  });
});

describe('stored occurrence counts', () => {
  it('limits the count query to the devices on the page', async () => {
    const occurrenceCounts = jest.fn(async (_s: string, _o: unknown) => new Map([['|m1|', 4]]));
    const svc = new AlarmsService(
      { occurrenceCounts, pickupCounts: async () => new Map() } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        liveOf: () => undefined,
        names: () => ({ deviceName: () => null, nodePath: () => null, knownDevice: () => true }),
      } as never,
    );
    const [dto] = await (svc as any).toDtos('s1', [rec('threshold'), rec('frequency')]);
    expect(occurrenceCounts).toHaveBeenCalledWith('s1', { deviceIds: ['m1'] });
    expect(dto.occurrences).toBe(4);
  });
});
