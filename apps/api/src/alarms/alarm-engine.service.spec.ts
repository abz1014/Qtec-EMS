/* eslint-disable @typescript-eslint/no-explicit-any -- in-memory fakes of the repositories and the relay */
/**
 * Host tests: the Nest layer around the pure engine, with in-memory fakes for the repositories, the relay and the
 * hierarchy. Time is driven by hand (`host.now`, `host.tick`) and by jest fake timers where the queue sleeps.
 */
import type { AlarmV2Dto } from '@qtech-ems/contracts';
import { AlarmEngineService, QUEUE_HARD_CAP, TICK_MS } from './alarm-engine.service';
import { ScopeResolver } from './scope-resolver';
import { systemRuleUuid } from './engine-map';

const T0 = Date.UTC(2026, 11, 4, 8, 0, 0);
const RULE_ID = '11111111-1111-4111-8111-111111111111';

const ruleRec = (over: Record<string, unknown> = {}, docOver: Record<string, unknown> = {}) => ({
  id: RULE_ID,
  siteId: 's1',
  name: 'High volts',
  kind: 'threshold',
  category: 'power_quality',
  enabled: true,
  priority: 'high',
  scopeNodeId: null,
  params: {},
  raiseDelayS: 0,
  clearDelayS: 0,
  legacy: false,
  isSystemOverride: false,
  revision: 3,
  doc: {
    schemaVersion: 1,
    id: RULE_ID,
    type: 'threshold',
    name: 'High volts',
    enabled: true,
    priority: 'high',
    scope: { kind: 'all' },
    delayOnS: 0,
    delayOffS: 0,
    tagKey: 'v_an',
    levels: { hi: { setpoint: 100, priority: 'high' } },
    ...docOver,
  },
  ...over,
});

interface Fixture {
  host: AlarmEngineService;
  resolver: ScopeResolver;
  published: { event: string; data: any }[];
  log: string[];
  instances: Record<string, jest.Mock>;
  incidents: Record<string, jest.Mock>;
  hierarchyRepo: { getCurrent: jest.Mock; listSiteDevices: jest.Mock };
  saved: () => void;
  feed: (device: string, tag: string, v: number) => void;
  provider: () => any;
  setRules: (r: unknown[]) => void;
  now: { t: number };
}

const INC_ID = '66666666-6666-4666-8666-666666666666';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** What the uuid columns do: a malformed id is a permanent Postgres error (22P02), not a quiet no-op. */
const uuidArg = (v: unknown): void => {
  if (typeof v === 'string' && UUID_RE.test(v)) return;
  throw Object.assign(new Error(`invalid input syntax for type uuid: "${String(v)}"`), {
    code: '22P02',
  });
};

async function make(
  opts: {
    rules?: unknown[];
    activeRows?: unknown[];
    openIncidents?: unknown[];
    devices?: string[];
    nodes?: unknown[];
    noWait?: boolean;
    /** Devices that have no demand tag at all (never report `p_dmd_present`). */
    noDemandTag?: string[];
    /** Devices of the site that are retired (disabled by collector sync). */
    retired?: string[];
  } = {},
): Promise<Fixture> {
  let rules = opts.rules ?? [ruleRec()];
  const published: Fixture['published'] = [];
  const log: string[] = [];
  const instances: Record<string, jest.Mock> = {};
  const mk = (
    name: string,
    impl: (...a: any[]) => unknown,
    ids: (a: any[]) => unknown[] = (a) => [a[0]],
  ) => {
    instances[name] = jest.fn(async (...a: unknown[]) => {
      log.push(`write:${name}`);
      ids(a).forEach(uuidArg);
      return impl(...a);
    });
  };
  mk(
    'pickup',
    (i: { id: string }) => ({ kind: 'opened', alarm: { id: i.id } }),
    (a) => [a[0].id],
  );
  for (const n of [
    'dropout',
    'touch',
    'recordExtreme',
    'ack',
    'shelve',
    'unshelve',
    'setSuppressed',
    'setChattering',
  ]) {
    mk(n, () => null);
  }
  instances['listActive'] = jest.fn(async () => opts.activeRows ?? []);
  instances['occurrenceCounts'] = jest.fn(async () => new Map());
  instances['list'] = jest.fn(async () => ({ items: [], next: null }));
  const incidents: Record<string, jest.Mock> = {
    listOpen: jest.fn(async () => opts.openIncidents ?? []),
    close: jest.fn(async (id: unknown) => uuidArg(id)),
    create: jest.fn(async (i: { id?: unknown }) => uuidArg(i.id)),
    attach: jest.fn(async (inc: unknown, alarm: unknown) => {
      uuidArg(inc);
      uuidArg(alarm);
    }),
  };
  const devices = opts.devices ?? ['m1'];
  const hierarchyRepo = {
    listSiteIds: jest.fn(async () => ['s1']),
    getCurrent: jest.fn(async () => ({ revision: 1, nodes: opts.nodes ?? [] })),
    listSiteDevices: jest.fn(async () =>
      devices.map((id) => ({ id, name: `Meter ${id}`, enabled: !opts.retired?.includes(id) })),
    ),
  };
  const savedListeners = new Set<() => void>();
  const hierarchy = {
    onSaved: (l: () => void) => {
      savedListeners.add(l);
      return () => savedListeners.delete(l);
    },
  };
  const now = { t: T0 };
  const resolver = new ScopeResolver(hierarchyRepo as never, hierarchy as never);
  resolver.now = () => now.t;
  let relayListener: any;
  let provider: () => any = () => null;
  const live = {
    addListener: (l: unknown) => {
      relayListener = l;
      return () => undefined;
    },
    publish: (event: string, data: unknown) => {
      log.push(`publish:${event}`);
      published.push({ event, data });
    },
    setAlarmCountsProvider: (p: () => unknown) => (provider = p as () => unknown),
    status: () => 'up',
    snapshot: () => ({ devices: [] }),
  };
  const host = new AlarmEngineService(
    { alarmEvalMs: 0 } as never,
    {
      list: jest.fn(async () => rules),
      create: jest.fn(),
    } as never,
    instances as never,
    incidents as never,
    { get: jest.fn(async () => ({ v: 1 })), put: jest.fn() } as never,
    { get: jest.fn(async (k: string) => (k === 'incident_window_s' ? 120 : 300)) } as never,
    resolver,
    {
      listTags: jest.fn(async (id: string) =>
        opts.noDemandTag?.includes(id)
          ? []
          : [{ key: 'p_dmd_present', unit: 'kW', meta: {} as Record<string, unknown> }],
      ),
      eventsSince: jest.fn(async () => []),
    } as never,
    { dataHealth: jest.fn(async () => []) } as never,
    live as never,
  );
  host.now = () => now.t;
  host.retryBaseMs = 10;
  resolver.onModuleInit();
  host.onModuleInit();
  if (!opts.noWait) await host.ready;
  return {
    host,
    resolver,
    published,
    log,
    instances,
    incidents,
    hierarchyRepo,
    saved: () => savedListeners.forEach((l) => l()),
    feed: (device, tag, v) =>
      relayListener.onValue(device, tag, { v, q: 0, t: new Date(now.t).toISOString() }),
    provider: () => provider(),
    setRules: (r) => (rules = r),
    now,
  };
}

const alarmFrames = (f: Fixture, type?: string) =>
  f.published
    .filter((p) => p.event === 'alarm')
    .map((p) => p.data as { transition: string; alarm: AlarmV2Dto })
    .filter((p) => !type || p.alarm.ruleType === type);

const userFrames = (f: Fixture) => alarmFrames(f, 'threshold');

/** Ingest one value now and run a tick (the relay buffer is flushed by `tick`). */
async function step(f: Fixture, device: string, tag: string, v: number, dtMs = TICK_MS) {
  f.now.t += dtMs;
  f.feed(device, tag, v);
  await f.host.tick(f.now.t);
}

describe('AlarmEngineService', () => {
  afterEach(() => jest.useRealTimers());

  it('picks up on a value, publishes the frame before the write and stores the same id', async () => {
    const f = await make();
    await step(f, 'm1', 'v_an', 150);
    const frames = userFrames(f);
    expect(frames.map((x) => x.transition)).toEqual(['pickup']);
    const a = frames[0]!.alarm;
    expect(a).toMatchObject({
      kind: 'threshold',
      level: 'hi',
      priority: 'high',
      state: 'active',
      ackState: 'active_unacked',
      deviceId: 'm1',
      deviceName: 'Meter m1',
      ruleId: RULE_ID,
      ruleName: 'High volts',
      category: 'power_quality',
      occurrences: 1,
      highlighted: true,
      revision: null,
      threshold: 100,
      peakValue: 150,
      extremeValue: 150,
    });
    expect(a.startedAt).toBe(new Date(f.now.t).toISOString());
    await f.host.flush();
    const pickup = f.instances['pickup']!.mock.calls.map((c) => c[0]).find(
      (i) => i.ruleId === RULE_ID,
    );
    expect(pickup).toMatchObject({
      id: a.id,
      ruleRevision: 3,
      kind: 'threshold',
      level: 'hi',
      priority: 'high',
      deviceId: 'm1',
      tagKey: 'v_an',
      direction: 'high',
      setpoint: 100,
    });
    // the frame went out before its write was issued
    expect(f.log.indexOf('publish:alarm')).toBeLessThan(f.log.lastIndexOf('write:pickup'));
    const firstUserFrame = f.log.findIndex((e, i) => e === 'publish:alarm' && i > 0);
    expect(firstUserFrame).toBeGreaterThan(-1);
  });

  it('publishes alarm_counts on every change and serves the counts provider', async () => {
    const f = await make();
    // the start-up notice (evaluation paused) is an info alarm: counted as info and unacked, never as H/M/L
    expect(f.provider()).toMatchObject({ high: 0, medium: 0, low: 0, info: 1, unacked: 1 });
    await step(f, 'm1', 'v_an', 150);
    const counts = f.published.filter((p) => p.event === 'alarm_counts');
    expect(counts.length).toBeGreaterThan(0);
    expect(counts[counts.length - 1]!.data).toEqual({
      type: 'alarm_counts',
      counts: f.host.engine.counts(),
    });
    expect(f.provider()).toMatchObject({ high: 1, medium: 0, low: 0, info: 1, unacked: 2 });
  });

  it('writes the drop-out with the extreme, and the ack of a REST call reaches the engine and the frame', async () => {
    const f = await make();
    await step(f, 'm1', 'v_an', 150);
    await step(f, 'm1', 'v_an', 160);
    const id = userFrames(f)[0]!.alarm.id;
    f.host.applyAck(id, { by: 'Operator', actorId: null }, 'looking', f.now.t);
    const acked = userFrames(f)
      .filter((x) => x.transition === 'ack')
      .pop()!;
    expect(acked.alarm).toMatchObject({
      ackState: 'active_acked',
      acknowledgedBy: 'Operator',
      ackNote: 'looking',
      id,
    });
    expect(f.host.liveOf(id)).toMatchObject({ occurrences: 1, highlighted: true });
    await step(f, 'm1', 'v_an', 80);
    const last = userFrames(f).pop()!;
    expect(last.transition).toBe('dropout');
    expect(last.alarm).toMatchObject({ state: 'cleared', ackState: 'normal', extremeValue: 160 });
    await f.host.flush();
    const drop = f.instances['dropout']!.mock.calls.find((c) => c[0] === id);
    expect(drop).toBeDefined();
    expect(
      f.instances['recordExtreme']!.mock.calls.some((c) => c[0] === id && c[1].value === 160),
    ).toBe(true);
    // no engine-originated `ack` write for a REST ack (the row was stored by the REST call)
    expect(f.instances['ack']).not.toHaveBeenCalled();
  });

  it('keeps the most severe level highlighted and re-sends the sibling frame when it changes', async () => {
    const f = await make({
      rules: [
        ruleRec(
          {},
          {
            levels: {
              hi: { setpoint: 100, priority: 'medium' },
              hihi: { setpoint: 140, priority: 'high' },
            },
          },
        ),
      ],
    });
    await step(f, 'm1', 'v_an', 120);
    expect(
      userFrames(f)
        .filter((x) => x.alarm.level === 'hi')
        .pop()!.alarm.highlighted,
    ).toBe(true);
    await step(f, 'm1', 'v_an', 150);
    const hi = userFrames(f)
      .filter((x) => x.alarm.level === 'hi')
      .pop()!;
    const hihi = userFrames(f)
      .filter((x) => x.alarm.level === 'hihi')
      .pop()!;
    expect(hihi.alarm.highlighted).toBe(true);
    expect(hi.alarm.highlighted).toBe(false);
    expect(hi.transition).toBe('update');
    // back to the lower level: the sibling takes the highlight again
    await step(f, 'm1', 'v_an', 120);
    expect(
      userFrames(f)
        .filter((x) => x.alarm.level === 'hi')
        .pop()!.alarm.highlighted,
    ).toBe(true);
  });

  describe('write-behind queue', () => {
    it('retries a failing write with backoff and keeps order', async () => {
      jest.useFakeTimers({ now: T0 });
      const f = await make();
      let fails = 2;
      f.instances['pickup']!.mockImplementation(async (i: { id: string }) => {
        f.log.push('write:pickup');
        if (fails-- > 0 && i.id) throw new Error('db down');
        return { kind: 'opened', alarm: { id: i.id } };
      });
      await step(f, 'm1', 'v_an', 150);
      await step(f, 'm1', 'v_an', 60);
      expect(f.host.queued()).toBeGreaterThan(0);
      await jest.advanceTimersByTimeAsync(500);
      expect(f.host.queued()).toBe(0);
      const order = f.log.filter((e) => e === 'write:pickup' || e === 'write:dropout');
      // pickups (the start-up notice and the alarm, some retried) all go before the alarm's dropout
      expect(order.lastIndexOf('write:pickup')).toBeLessThan(order.lastIndexOf('write:dropout'));
      expect(f.instances['pickup']!.mock.calls.length).toBeGreaterThanOrEqual(3);
    });

    it('raises the write-failure alarm after repeated failures and clears it when the queue drains', async () => {
      jest.useFakeTimers({ now: T0 });
      const f = await make();
      let fails = 4;
      f.instances['pickup']!.mockImplementation(async (i: { id: string }) => {
        if (fails-- > 0) throw new Error('db down');
        return { kind: 'opened', alarm: { id: i.id } };
      });
      await step(f, 'm1', 'v_an', 150);
      await jest.advanceTimersByTimeAsync(200);
      const sys = () => f.host.engine.snapshots().filter((s) => s.ruleId === 'sys.write_failures');
      expect(f.host.queued()).toBe(0);
      const frames = alarmFrames(f, 'system');
      expect(frames.some((x) => x.alarm.ruleName.toLowerCase().includes('write'))).toBe(true);
      expect(sys().every((s) => s.state !== 'active_unacked' && s.state !== 'active_acked')).toBe(
        true,
      );
    });

    it('drops a write after the attempt cap and goes on with the next', async () => {
      jest.useFakeTimers({ now: T0 });
      const f = await make();
      f.instances['touch']!.mockRejectedValue(new Error('never'));
      let first = true;
      f.instances['pickup']!.mockImplementation(
        async (i: { id: string; ruleId: string | null }) => {
          if (i.ruleId === RULE_ID && first) {
            first = false;
            throw new Error('poison');
          }
          return { kind: 'opened', alarm: { id: i.id } };
        },
      );
      await step(f, 'm1', 'v_an', 150);
      await jest.advanceTimersByTimeAsync(60_000);
      expect(f.host.queued()).toBe(0);
    });
  });

  describe('scope cache and rebuild', () => {
    const nodes = (devices: string[]) => [
      {
        id: 'site',
        parentId: null,
        kind: 'site',
        name: 'Site',
        deviceId: null,
        isTotal: false,
        sortOrder: 0,
        path: '/site/',
        depth: 0,
      },
      {
        id: 'n1',
        parentId: 'site',
        kind: 'area',
        name: 'Area 1',
        deviceId: null,
        isTotal: false,
        sortOrder: 0,
        path: '/site/n1/',
        depth: 1,
      },
      ...devices.map((d, i) => ({
        id: `mn-${d}`,
        parentId: 'n1',
        kind: 'meter',
        name: d,
        deviceId: d,
        isTotal: false,
        sortOrder: i,
        path: `/site/n1/mn-${d}/`,
        depth: 2,
      })),
    ];
    const scoped = ruleRec({}, { scope: { kind: 'node', id: 'n1', includeDescendants: true } });

    it('uses the cached hierarchy until it is saved, then rebuilds the rules for the new meters', async () => {
      const f = await make({ rules: [scoped], devices: ['m1', 'm2'], nodes: nodes(['m1']) });
      const loads = f.hierarchyRepo.getCurrent.mock.calls.length;
      expect(f.host.engine.snapshots().length).toBeGreaterThanOrEqual(0);

      // m2 is not under the node yet
      await step(f, 'm2', 'v_an', 150);
      expect(userFrames(f).filter((x) => x.alarm.deviceId === 'm2')).toHaveLength(0);

      // the hierarchy changes in storage, but the cache still answers
      f.hierarchyRepo.getCurrent.mockImplementation(async () => ({
        revision: 2,
        nodes: nodes(['m1', 'm2']),
      }));
      await f.host.requestRebuild();
      expect(f.hierarchyRepo.getCurrent.mock.calls.length).toBe(loads);
      await step(f, 'm2', 'v_an', 151);
      expect(userFrames(f).filter((x) => x.alarm.deviceId === 'm2')).toHaveLength(0);

      // P1's hook fires after a save: the cache is dropped and the host rebuilds
      f.saved();
      await f.host.requestRebuild();
      expect(f.hierarchyRepo.getCurrent.mock.calls.length).toBeGreaterThan(loads);
      await step(f, 'm2', 'v_an', 152);
      expect(userFrames(f).filter((x) => x.alarm.deviceId === 'm2')).toHaveLength(1);
    });

    it('expires the cache after its TTL even without a save', async () => {
      const f = await make({ rules: [scoped], devices: ['m1'], nodes: nodes(['m1']) });
      const loads = f.hierarchyRepo.getCurrent.mock.calls.length;
      await f.resolver.directory('s1');
      expect(f.hierarchyRepo.getCurrent.mock.calls.length).toBe(loads);
      f.now.t += 61_000;
      await f.resolver.directory('s1');
      expect(f.hierarchyRepo.getCurrent.mock.calls.length).toBe(loads + 1);
    });

    it('re-evaluates after a rule edit: a removed rule drops its alarm', async () => {
      const f = await make();
      await step(f, 'm1', 'v_an', 150);
      const id = userFrames(f)[0]!.alarm.id;
      f.setRules([]);
      await f.host.requestRebuild();
      await f.host.flush();
      expect(f.host.liveOf(id)).toBeUndefined();
    });
  });

  describe('start-up', () => {
    const row = (over: Record<string, unknown> = {}) => ({
      id: '22222222-2222-4222-8222-222222222222',
      siteId: 's1',
      ruleId: RULE_ID,
      ruleRevision: 3,
      kind: 'threshold',
      level: 'hi',
      category: 'power_quality',
      deviceId: 'm1',
      tagKey: 'v_an',
      priority: 'high',
      state: 'active',
      ackState: 'active_unacked',
      startedAt: new Date(T0 - 60_000),
      lastPickupAt: new Date(T0 - 60_000),
      lastPickupKey: new Date(T0 - 60_000).toISOString(),
      clearedAt: null,
      lastValue: 130,
      setpoint: 100,
      unit: 'V',
      direction: 'high',
      detail: {},
      extremeValue: 140,
      extremeAt: new Date(T0 - 30_000),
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
      revision: 5,
      ...over,
    });

    it('restores active alarms with their stored id and occurrence count', async () => {
      const f = await make({ activeRows: [row()] });
      expect(f.host.liveOf('22222222-2222-4222-8222-222222222222')).toMatchObject({
        occurrences: 1,
        highlighted: true,
      });
      expect(f.instances['dropout']).not.toHaveBeenCalled();
    });

    it('closes rows no rule evaluates any more', async () => {
      const f = await make({
        activeRows: [row({ ruleId: '33333333-3333-4333-8333-333333333333' })],
      });
      expect(f.instances['dropout']).toHaveBeenCalledTimes(1);
      expect(f.host.liveOf('22222222-2222-4222-8222-222222222222')).toBeUndefined();
    });

    it('closes incidents left open (incidents are not restored)', async () => {
      const f = await make({ openIncidents: [{ id: INC_ID, siteId: 's1' }] });
      expect(f.incidents['close']).toHaveBeenCalledWith(INC_ID, expect.any(Date));
    });

    it('closes a W5 row without a level on a levelled rule and opens exactly one fresh row', async () => {
      const f = await make({ activeRows: [row({ level: '' })] });
      const oldId = '22222222-2222-4222-8222-222222222222';
      expect(f.host.liveOf(oldId)).toBeUndefined();
      expect(f.instances['dropout']).toHaveBeenCalledWith(oldId, expect.any(Date), 130);
      expect(f.instances['ack']).toHaveBeenCalledWith(
        oldId,
        expect.objectContaining({ by: 'system', note: expect.stringContaining('migrated') }),
        null,
      );
      await step(f, 'm1', 'v_an', 150);
      await f.host.flush();
      const pickups = f.instances['pickup']!.mock.calls.map((c) => c[0]).filter(
        (i) => i.ruleId === RULE_ID,
      );
      expect(pickups).toHaveLength(1);
      expect(pickups[0].id).not.toBe(oldId);
      expect(pickups[0].level).toBe('hi');
    });

    it('keeps one row per key (the active one) and closes the duplicates', async () => {
      const dupId = '33333333-3333-4333-8333-333333333333';
      const f = await make({
        activeRows: [
          row({
            id: dupId,
            state: 'cleared',
            ackState: 'rtn_unacked',
            clearedAt: new Date(T0 - 1000),
            lastPickupAt: new Date(T0 - 120_000),
          }),
          row(),
        ],
      });
      expect(f.host.liveOf('22222222-2222-4222-8222-222222222222')).toBeDefined();
      expect(f.host.liveOf(dupId)).toBeUndefined();
      expect(f.instances['dropout']).not.toHaveBeenCalled(); // the duplicate was already cleared
      expect(f.instances['ack']).toHaveBeenCalledWith(
        dupId,
        expect.objectContaining({ by: 'system' }),
        null,
      );
    });

    it('clears a restored "no meters" notice whose rule now resolves', async () => {
      const f = await make({
        activeRows: [
          row({
            id: '55555555-5555-4555-8555-555555555555',
            kind: 'system',
            ruleId: systemRuleUuid('sys.rule_unresolved'),
            deviceId: 'gone-rule',
            level: '',
            category: 'system_health',
            priority: 'info',
            tagKey: null,
          }),
        ],
      });
      const s = f.host.engine.snapshots().find((x) => x.ruleId === 'sys.rule_unresolved');
      expect(s?.state).not.toBe('active_unacked');
      expect(s?.state).not.toBe('active_acked');
    });

    it('announces that evaluation was paused, then clears the notice after the grace period', async () => {
      const f = await make();
      const sysId = systemRuleUuid('sys.engine_paused');
      const paused = () => f.host.engine.snapshots().find((s) => s.ruleId === 'sys.engine_paused');
      expect(paused()?.state).toBe('active_unacked');
      expect(
        alarmFrames(f, 'system').some(
          (x) => x.alarm.priority === 'info' && x.alarm.ruleId === sysId,
        ),
      ).toBe(true);
      await f.host.tick(f.now.t + 10_000);
      expect(paused()?.state).toBe('rtn_unacked');
    });
  });

  it('acknowledges the earlier unacknowledged occurrence when a key picks up again', async () => {
    const f = await make();
    await step(f, 'm1', 'v_an', 150);
    const first = userFrames(f)[0]!.alarm.id;
    await step(f, 'm1', 'v_an', 80); // cleared, never acknowledged: rtn_unacked
    await step(f, 'm1', 'v_an', 160);
    await f.host.flush();
    const second = userFrames(f)
      .filter((x) => x.transition === 'pickup')
      .pop()!.alarm.id;
    expect(second).not.toBe(first);
    expect(f.instances['ack']).toHaveBeenCalledWith(
      first,
      expect.objectContaining({ by: 'system', note: expect.stringContaining('superseded') }),
      null,
    );
    // frame counts count one high alarm, as the stored rows now do
    expect(f.provider().high).toBe(1);
  });

  it('gives no counts until the stored alarms are restored', async () => {
    const f = await make({ noWait: true });
    expect(f.provider()).toBeNull();
    await f.host.ready;
    expect(f.provider()).not.toBeNull();
  });

  it('coalesces value refreshes per alarm', async () => {
    const f = await make();
    await step(f, 'm1', 'v_an', 150);
    await f.host.flush();
    f.instances['touch']!.mockClear();
    f.feed('m1', 'v_an', 160);
    f.host.flushDeltas();
    f.host.touchValues();
    f.feed('m1', 'v_an', 170);
    f.host.flushDeltas();
    f.host.touchValues();
    await f.host.flush();
    const calls = f.instances['touch']!.mock.calls;
    expect(calls.length).toBeLessThanOrEqual(1);
    expect(calls[calls.length - 1]![1]).toBe(170);
  });

  it('dead-letters a write that never succeeds instead of blocking the queue', async () => {
    jest.useFakeTimers({ now: T0 });
    const f = await make();
    f.instances['setChattering']!.mockRejectedValue(new Error('never'));
    (f.host as any).enqueue('poison', () => f.instances['setChattering']!());
    let ran = false;
    (f.host as any).enqueue('after', async () => {
      ran = true;
    });
    await jest.advanceTimersByTimeAsync(120_000);
    expect(ran).toBe(true);
    expect(f.host.queued()).toBe(0);
    expect(f.host.deadLettered()).toBe(1);
  });

  it('dead-letters a permanent database error at once (no retries) and logs it', async () => {
    jest.useFakeTimers({ now: T0 });
    const f = await make();
    const errSpy = jest.spyOn((f.host as any).log, 'error').mockImplementation(() => undefined);
    const attempts = jest.fn(async () => {
      throw Object.assign(new Error('invalid input syntax for type uuid: "inc-1"'), {
        code: '22P02',
      });
    });
    (f.host as any).enqueue('bad id', attempts);
    let ran = false;
    (f.host as any).enqueue('after', async () => {
      ran = true;
    });
    await jest.advanceTimersByTimeAsync(100);
    expect(attempts).toHaveBeenCalledTimes(1);
    expect(ran).toBe(true);
    expect(f.host.deadLettered()).toBe(1);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('dead-lettered at once'));
    // a transient error is still retried
    const flaky = jest
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('deadlock'), { code: '40P01' }))
      .mockResolvedValue(undefined);
    (f.host as any).enqueue('flaky', flaky);
    await jest.advanceTimersByTimeAsync(120_000);
    expect(flaky).toHaveBeenCalledTimes(2);
    expect(f.host.deadLettered()).toBe(1);
  });

  it('the fake repositories reject a non-uuid id like the database does', async () => {
    const f = await make();
    await expect(f.incidents['create']!({ id: 'inc-1' })).rejects.toMatchObject({ code: '22P02' });
    await expect(f.instances['dropout']!('nope', new Date(), 1)).rejects.toMatchObject({
      code: '22P02',
    });
  });

  it('lets an ack wait for the pick-up write of the same alarm', async () => {
    const f = await make();
    let release!: () => void;
    f.instances['pickup']!.mockImplementation(
      (i: { id: string }) =>
        new Promise((r) => {
          release = () => r({ kind: 'opened', alarm: { id: i.id } });
        }),
    );
    await step(f, 'm1', 'v_an', 150);
    const id = userFrames(f)[0]!.alarm.id;
    let settled = false;
    const p = f.host.settle([id]).then(() => (settled = true));
    await new Promise((r) => setImmediate(r));
    expect(settled).toBe(false);
    release();
    await p;
    expect(settled).toBe(true);
  });

  it('raises an info alarm for a demand rule that finds no total meter', async () => {
    const f = await make({
      rules: [
        ruleRec({ kind: 'demand_mdi', legacy: true, doc: {}, params: { pct: 90 }, name: 'Demand' }),
      ],
    });
    const s = f.host.engine.snapshots().find((x) => x.ruleId === 'sys.rule_unresolved');
    expect(s).toMatchObject({ priority: 'info', state: 'active_unacked' });
    expect(
      alarmFrames(f, 'system').some((x) => x.alarm.ruleName === 'Rule has no meters to evaluate'),
    ).toBe(true);
  });

  describe('demand rule sources (sum of incomers or one pinned meter)', () => {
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
    const tree = [
      node('site', null, 'site', { path: '/site/' }),
      node('t1', 'site', 'transformer', { path: '/site/t1/' }),
      node('t2', 'site', 'transformer', { path: '/site/t2/' }),
      node('i1', 't1', 'meter', { deviceId: 'm1', isTotal: true, path: '/site/t1/i1/' }),
      node('i2', 't2', 'meter', { deviceId: 'm2', isTotal: true, path: '/site/t2/i2/' }),
      node('x', 'site', 'meter', { deviceId: 'm3', path: '/site/x/' }),
    ];
    const demand = (source?: unknown) =>
      ruleRec({
        kind: 'demand_mdi',
        doc: {
          schemaVersion: 1,
          id: RULE_ID,
          type: 'demand_mdi',
          name: 'Demand',
          enabled: true,
          priority: 'high',
          scope: { kind: 'all' },
          delayOnS: 0,
          delayOffS: 0,
          ...(source ? { source } : {}),
        },
      });
    const engineRule = (f: Fixture) => (f.host as any).engineRules.get(RULE_ID);
    const unresolved = (f: Fixture) =>
      f.host.engine.snapshots().some((x) => x.ruleId === 'sys.rule_unresolved');

    it('sums every incomer and the unmetered plain meter by default (no source field = sum), no rule_unresolved', async () => {
      const f = await make({ rules: [demand()], devices: ['m1', 'm2', 'm3'], nodes: tree });
      expect(engineRule(f)).toMatchObject({ deviceIds: ['m1'], sumDeviceIds: ['m1', 'm2', 'm3'] });
      expect(unresolved(f)).toBe(false);
      const g = await make({
        rules: [demand({ mode: 'sum' })],
        devices: ['m1', 'm2', 'm3'],
        nodes: tree,
      });
      expect(engineRule(g)).toMatchObject({ sumDeviceIds: ['m1', 'm2', 'm3'] });
    });

    it('leaves a retired incomer out of the sum', async () => {
      const f = await make({
        rules: [demand()],
        devices: ['m1', 'm2', 'm3'],
        retired: ['m2'],
        nodes: tree,
      });
      expect(engineRule(f)).toMatchObject({ deviceIds: ['m1'] });
      expect(engineRule(f).sumDeviceIds).toEqual(['m1', 'm3']);
    });

    it('meter mode reads the pinned meter only', async () => {
      const f = await make({
        rules: [demand({ mode: 'meter', deviceId: 'm2' })],
        devices: ['m1', 'm2', 'm3'],
        nodes: tree,
      });
      expect(engineRule(f)).toMatchObject({ deviceIds: ['m2'] });
      expect(engineRule(f).sumDeviceIds).toBeUndefined();
      expect(unresolved(f)).toBe(false);
    });

    it('a pinned meter that is retired later fires rule_unresolved, with the reason, and does not fall back to the sum', async () => {
      const f = await make({
        rules: [demand({ mode: 'meter', deviceId: 'm2' })],
        devices: ['m1', 'm2', 'm3'],
        nodes: tree,
      });
      const warn = jest.spyOn((f.host as any).log, 'warn').mockImplementation(() => undefined);
      f.hierarchyRepo.listSiteDevices.mockImplementation(async () =>
        ['m1', 'm2', 'm3'].map((id) => ({ id, name: id, enabled: id !== 'm2' })),
      );
      f.saved();
      await f.host.requestRebuild();
      expect(engineRule(f).deviceIds).toEqual([]);
      expect(engineRule(f).sumDeviceIds).toBeUndefined();
      expect(unresolved(f)).toBe(true);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('pinned meter "m2" is retired'));
      // the reason is the text of the alarm and is exposed for the rule DTO
      expect(f.host.unresolvedReason(RULE_ID)).toBe('pinned meter "m2" is retired');
      expect(
        alarmFrames(f, 'system').some((x) => x.alarm.ruleName === 'Pinned meter "m2" is retired'),
      ).toBe(true);
    });

    it('the alarm text follows a changed reason and falls back to the generic name', async () => {
      const f = await make({
        rules: [demand({ mode: 'meter', deviceId: 'm2' })],
        devices: ['m1', 'm2', 'm3'],
        nodes: tree,
      });
      jest.spyOn((f.host as any).log, 'warn').mockImplementation(() => undefined);
      const retire = (ids: string[]) =>
        f.hierarchyRepo.listSiteDevices.mockImplementation(async () =>
          ['m1', 'm2', 'm3'].map((id) => ({ id, name: id, enabled: !ids.includes(id) })),
        );
      retire(['m2']);
      f.saved();
      await f.host.requestRebuild();
      expect(f.host.unresolvedReason(RULE_ID)).toBe('pinned meter "m2" is retired');
      // the pin is removed (sum) while every incomer is retired: still unresolved, other reason
      retire(['m1', 'm2', 'm3']);
      f.setRules([demand()]);
      f.saved();
      await f.host.requestRebuild();
      expect(f.host.unresolvedReason(RULE_ID)).not.toContain('pinned meter');
      const live = f.host.engine.snapshots().filter((x) => x.ruleId === 'sys.rule_unresolved');
      expect(live).toHaveLength(1);
      expect(live[0].ruleName).not.toMatch(/pinned meter/i);
      // the new text is stored and published, not only held in the engine
      await f.host.flush();
      const stored = f.instances['pickup']!.mock.calls.map(
        (c) => (c[0] as { detail: { ruleName: string }; ruleId: string }).detail.ruleName,
      ).filter((n) => /meter|incomer/i.test(n));
      expect(stored[0]).toBe('Pinned meter "m2" is retired');
      expect(stored[stored.length - 1]).not.toMatch(/pinned meter/i);
      expect(alarmFrames(f, 'system').map((x) => x.transition)).toContain('update');
    });

    it('a pinned meter that is not in the site any more also fires rule_unresolved', async () => {
      const f = await make({
        rules: [demand({ mode: 'meter', deviceId: 'ghost' })],
        devices: ['m1', 'm2', 'm3'],
        nodes: tree,
      });
      expect(unresolved(f)).toBe(true);
      expect(f.host.unresolvedReason(RULE_ID)).toMatch(/does not exist in the site/);
    });

    it('a pinned meter moved out of the rule node later fires rule_unresolved, not the sum', async () => {
      const scoped = ruleRec({
        kind: 'demand_mdi',
        doc: {
          schemaVersion: 1,
          id: RULE_ID,
          type: 'demand_mdi',
          name: 'Demand',
          enabled: true,
          priority: 'high',
          scope: { kind: 'node', id: 't1', includeDescendants: true },
          source: { mode: 'meter', deviceId: 'm1' },
          delayOnS: 0,
          delayOffS: 0,
        },
      });
      const f = await make({ rules: [scoped], devices: ['m1', 'm2', 'm3'], nodes: tree });
      expect(engineRule(f)).toMatchObject({ deviceIds: ['m1'] });
      expect(unresolved(f)).toBe(false);
      jest.spyOn((f.host as any).log, 'warn').mockImplementation(() => undefined);
      // the meter is moved under the other transformer
      f.hierarchyRepo.getCurrent.mockImplementation(async () => ({
        revision: 2,
        nodes: tree.map((x) =>
          x.id === 'i1' ? { ...x, parentId: 't2', path: '/site/t2/i1/' } : x,
        ),
      }));
      f.saved();
      await f.host.requestRebuild();
      expect(engineRule(f).deviceIds).toEqual([]);
      expect(engineRule(f).sumDeviceIds).toBeUndefined();
      expect(unresolved(f)).toBe(true);
      expect(f.host.unresolvedReason(RULE_ID)).toBe('pinned meter "m1" is not under the rule node');
    });

    it('a summed source that never reports the demand tag fires rule_unresolved naming the meter', async () => {
      const f = await make({
        rules: [demand()],
        devices: ['m1', 'm2', 'm3'],
        nodes: tree,
        noDemandTag: ['m2'],
      });
      expect(unresolved(f)).toBe(true);
      expect(f.host.unresolvedReason(RULE_ID)).toBe(
        'meter "Meter m2" has no demand reading (p_dmd_present)',
      );
      // the rule still evaluates (its reading is unknown), only the cause is named
      expect(engineRule(f)).toMatchObject({ sumDeviceIds: ['m1', 'm2', 'm3'] });
    });

    it('a source that is merely offline or stale is not unresolved: that is the comm-loss and stale alarms', async () => {
      const f = await make({ rules: [demand()], devices: ['m1', 'm2', 'm3'], nodes: tree });
      f.feed('m1', 'p_dmd_present', 100);
      // m2 and m3 never delivered a value (offline): unknown demand for the evaluation, nothing unresolved
      await f.host.tick(f.now.t + TICK_MS);
      expect(unresolved(f)).toBe(false);
      expect(f.host.unresolvedReason(RULE_ID)).toBeNull();
    });

    it('a single pinned meter without the demand tag is named too', async () => {
      const f = await make({
        rules: [demand({ mode: 'meter', deviceId: 'm1' })],
        devices: ['m1', 'm2', 'm3'],
        nodes: tree,
        noDemandTag: ['m1'],
      });
      expect(f.host.unresolvedReason(RULE_ID)).toBe(
        'meter "Meter m1" has no demand reading (p_dmd_present)',
      );
    });

    it('has no reason while the rule resolves', async () => {
      const f = await make({ rules: [demand()], devices: ['m1', 'm2', 'm3'], nodes: tree });
      expect(f.host.unresolvedReason(RULE_ID)).toBeNull();
    });
  });

  it('settle waits for the pick-up of that alarm only, not for the whole queue', async () => {
    const f = await make();
    await step(f, 'm1', 'v_an', 150);
    const id = userFrames(f)[0]!.alarm.id;
    (f.host as any).enqueue('stuck', () => new Promise(() => undefined));
    await Promise.race([
      f.host.settle([id], 5000),
      new Promise((_, rej) =>
        setTimeout(() => rej(new Error('settle waited for the queue')), 1000),
      ),
    ]);
    expect(f.instances['pickup']).toHaveBeenCalled();
  });

  it('a running touch is not overwritten by a newer value (flag on the job)', async () => {
    const f = await make();
    await step(f, 'm1', 'v_an', 150);
    await f.host.flush();
    f.instances['touch']!.mockClear();
    let release!: () => void;
    f.instances['touch']!.mockImplementationOnce(
      () => new Promise<null>((r) => (release = () => r(null))),
    );
    f.feed('m1', 'v_an', 160);
    f.host.flushDeltas();
    f.host.touchValues();
    await new Promise((r) => setImmediate(r)); // the first touch is running now
    f.feed('m1', 'v_an', 170);
    f.host.flushDeltas();
    f.host.touchValues();
    release();
    await f.host.flush();
    expect(f.instances['touch']!.mock.calls.map((c) => c[1])).toEqual([160, 170]);
  });

  it('drops and counts state changes past the hard cap instead of growing without bound', async () => {
    const f = await make();
    (f.host as any).enqueue('stuck', () => new Promise(() => undefined));
    for (let i = 0; i < QUEUE_HARD_CAP + 5; i++)
      (f.host as any).enqueue(`w${i}`, async () => undefined);
    expect(f.host.queued()).toBe(QUEUE_HARD_CAP);
    expect(f.host.droppedWrites()).toBeGreaterThanOrEqual(5);
  });

  it('polls collector events with a cursor and feeds the engine', async () => {
    const f = await make();
    const eventsSince = (f.host as any).history.eventsSince as jest.Mock;
    eventsSince.mockResolvedValueOnce([
      {
        id: '44444444-4444-4444-8444-444444444444',
        time: new Date(T0 + 5000).toISOString(),
        kind: 'counter_reset',
        device_id: 'm1',
      },
    ]);
    await f.host.pollEvents(f.now.t + 6000);
    await f.host.pollEvents(f.now.t + 7000);
    expect(eventsSince.mock.calls[0]![0]).toBe(new Date(T0).toISOString());
    expect(eventsSince.mock.calls[0]![1]).toBe('00000000-0000-0000-0000-000000000000');
    expect(eventsSince.mock.calls[1]![0]).toBe(new Date(T0 + 5000).toISOString());
    expect(eventsSince.mock.calls[1]![1]).toBe('44444444-4444-4444-8444-444444444444');
  });

  it('survives a failing notifier', async () => {
    const f = await make();
    (f.host as any).notifier = {
      onPickup: () => {
        throw new Error('notifier down');
      },
      onIncidentOpen: () => undefined,
    };
    await step(f, 'm1', 'v_an', 150);
    expect(userFrames(f)).toHaveLength(1);
  });
});
