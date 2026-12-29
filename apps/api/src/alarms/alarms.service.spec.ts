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
  describe('a missing incomer', () => {
    // two transformers, each with its incomer and a feeder that has its own Total; below the first, a third level
    const nodes = [
      node('site', null, 'site'),
      node('t1', 'site', 'transformer'),
      node('i1', 't1', 'meter', { deviceId: 'm1', isTotal: true }),
      node('a1', 't1', 'area'),
      node('a1tot', 'a1', 'meter', { deviceId: 'a1', isTotal: true }),
      node('sub', 'a1', 'feeder'),
      node('subtot', 'sub', 'meter', { deviceId: 'sub', isTotal: true }),
      node('t2', 'site', 'transformer'),
      node('i2', 't2', 'meter', { deviceId: 'm2', isTotal: true }),
      node('a2', 't2', 'feeder'),
      node('a2tot', 'a2', 'meter', { deviceId: 'f2', isTotal: true }),
    ];
    const without = (...out: string[]) => {
      const all = ['m1', 'a1', 'sub', 'm2', 'f2'];
      const d = dir(
        nodes,
        all.filter((id) => !out.includes(id)),
      ) as object;
      return { ...d, retiredIds: out } as never;
    };
    const lost = (name: string) => ({
      ids: [],
      mode: 'sum',
      unresolved: `incomer "${name}" is disabled or retired`,
    });
    it('one of two incomers gone: no figure, never the other one plus feeders', () => {
      expect(r.demandSources(without('m2'), null, undefined)).toEqual(lost('i2'));
      expect(r.demandSources(without('m2'), 't2', undefined)).toEqual(lost('i2'));
      expect(r.coveringTotals(without('m2'), 't1')).toEqual(['m1']);
    });
    it('a retired feeder below a live incomer changes nothing', () => {
      expect(r.coveringTotals(without('f2', 'a1', 'sub'), null)).toEqual(['m1', 'm2']);
    });
    it('three levels: only what measures the rule node counts', () => {
      expect(r.coveringTotals(without('a1'), null)).toEqual(['m1', 'm2']);
      expect(r.demandSources(without('a1'), 'a1', undefined)).toEqual(lost('a1tot'));
      expect(r.coveringTotals(without('a1'), 'sub')).toEqual(['sub']);
    });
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

describe('shelve pre-check time limit (#226)', () => {
  const mk = (host: Record<string, unknown>) =>
    new AlarmsService(
      { get: async () => rec('threshold') } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { precheckWaitMs: 2_000, ...host } as never,
    );
  const who = { by: 'op', actorId: null } as never;

  it('shares one 2 s budget between the pending create and the queue, then answers 503', async () => {
    const settle = jest.fn(async (_ids: string[], _ms: number) => {
      await new Promise((r) => setTimeout(r, 30));
    });
    const drainedWithin = jest.fn(async (_ms: number) => false);
    const applyShelve = jest.fn();
    const svc = mk({ settle, drainedWithin, applyShelve });
    await expect(svc.shelve('a1', who, 30, 'n', null)).rejects.toMatchObject({ status: 503 });
    expect(settle.mock.calls[0]![1]).toBe(2_000);
    const left = drainedWithin.mock.calls[0]![0];
    expect(left).toBeLessThan(2_000);
    expect(left).toBeGreaterThan(1_500);
    expect(applyShelve).not.toHaveBeenCalled();
  });

  it('unshelve is bounded the same way', async () => {
    const settle = jest.fn(async (_ids: string[], _ms: number) => undefined);
    const drainedWithin = jest.fn(async (_ms: number) => false);
    const svc = mk({ settle, drainedWithin });
    await expect(svc.unshelve('a1', who)).rejects.toMatchObject({ status: 503 });
    expect(settle.mock.calls[0]![1]).toBe(2_000);
    expect(drainedWithin.mock.calls[0]![0]).toBeLessThanOrEqual(2_000);
  });

  it('a call with a pending create that never settles in time gets no extra queue wait', async () => {
    jest.useFakeTimers();
    try {
      const drainedWithin = jest.fn(async (_ms: number) => false);
      const svc = mk({
        settle: () => new Promise<void>((r) => setTimeout(r, 2_000)),
        drainedWithin,
      });
      const p = svc.shelve('a1', who, 30, 'n', null);
      const assertion = expect(p).rejects.toMatchObject({ status: 503 });
      await jest.advanceTimersByTimeAsync(2_100);
      await assertion;
      expect(drainedWithin.mock.calls[0]![0]).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});
