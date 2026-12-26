/* eslint-disable @typescript-eslint/no-explicit-any -- in-memory fakes of the repositories and the relay */
/**
 * Host tests: the Nest layer around the pure engine, with in-memory fakes for the repositories, the relay and the
 * hierarchy. Time is driven by hand (`host.now`, `host.tick`) and by jest fake timers where the queue sleeps.
 */
import { PgHeldReadings } from './held-readings';
import type { AlarmV2Dto } from '@qtech-ems/contracts';
import {
  EVENTS_MS,
  HELD_READ_TIMEOUT_MS,
  AlarmEngineService,
  DEFAULT_QUEUE_LIMITS,
  HEARTBEAT_KEY,
  HELD_KEY,
  PENDING_KEY,
  MAX_EXTREME_HISTORY,
  QUEUE_HARD_CAP,
  QUEUE_STEP_CAP,
  TICK_MS,
} from './alarm-engine.service';

import { AlarmRuleDocSchema } from '@qtech-ems/contracts';
import { synthesizeLegacyDoc } from '../app-db/alarm.repositories';
import { planW5Demand } from './w5-demand-retire';
import { ScopeResolver } from './scope-resolver';
import { systemRuleUuid } from './engine-map';
import type { BucketRow } from './engine/catchup';

/** Small queue limits for the ceiling tests (production: 100k jobs, 400k steps, 16 extremes). */
const CAP = 20;
const STEPCAP = 60;
const XMAX = 4;
const small = (f: { host: AlarmEngineService }): void => {
  Object.assign(f.host.limits, { hardCap: CAP, stepCap: STEPCAP, maxExtreme: XMAX });
};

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
  pendingValue: () => Record<string, unknown> | undefined;
  incidents: Record<string, jest.Mock>;
  hierarchyRepo: { getCurrent: jest.Mock; listSiteDevices: jest.Mock };
  saved: () => void;
  feed: (device: string, tag: string, v: number) => void;
  device: (id: string, online: boolean) => void;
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
    /** Tags of a meter, where its own reference values matter (default: the demand tag only). */
    tags?: Record<string, { key: string; unit: string; meta: Record<string, unknown> }[]>;
    /** Devices of the site that are retired (disabled by collector sync). */
    retired?: string[];
    /** F-11: replaced meters (old -> new); a test changes the array to save or undo one. */
    links?: { oldDeviceId: string; newDeviceId: string; undoneAt: Date | null }[];
    /** The site's contract MDI in kW (setting `contract_mdi_kw`); unset = not configured. */
    contractMdiKw?: number;
    /** "Limits and targets" values by setting key; read at every rule rebuild, so a test may change them. */
    limits?: Record<string, number>;
    /** Catch-up (D-3): the stored sign of life of the previous run, and the 1-minute history of the gap. */
    heartbeat?: number;
    /** A catch-up window an earlier run left unfinished (`alarm_catchup_pending`). */
    pending?: Record<string, unknown>;
    /** Settings reads / the pending-window write fail (a database blip). */
    failSettingsGet?: boolean;
    failPendingPut?: boolean;
    /** Alarm transitions the engine finds after the sign of life: `instances.history`. */
    transitions?: (filter: { from?: Date; to?: Date }) => { time: Date }[];
    history?: (from: number, to: number) => BucketRow[];
    /** Rows `instances.list` returns (catch-up looks up the newest alarm activity and the rows stored in its window). */
    listRows?: (filter: { startedFrom?: Date }) => unknown[];
    /** Line events (F-12a) the start-up reconcile reads from the event table. */
    lineEvents?: unknown[];
    /** Calls of the notifier hook: [priority, alarm id]. */
    notified?: [string, string][];
    /** Every `settings.put` call: [key, value]. */
    puts?: [string, unknown][];
    /** Every alarm the notifier hook received. */
    notifiedDto?: AlarmV2Dto[];
    /** Titles of the incidents the notifier hook received. */
    notifiedIncidents?: string[];
    /** Held meter-offline messages an earlier run left on record (`alarm_notify_held`). */
    held?: Record<string, unknown>;
    /** N-42: energy jumps waiting for a review (meter -> count); a test changes the map to review or hold. */
    jumps?: Map<string, number>;
    /** Starts the host's own timers (off by default: tests drive it by hand). */
    timers?: boolean;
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
    'setDetail',
  ]) {
    mk(n, () => null);
  }
  instances['history'] = jest.fn(async (q: { from?: Date; to?: Date }) => ({
    items: (opts.transitions ? opts.transitions(q) : []).sort(
      (a, b) => b.time.getTime() - a.time.getTime(),
    ),
    next: null,
  }));
  let pendingValue: Record<string, unknown> | undefined = opts.pending;
  instances['listActive'] = jest.fn(async () => opts.activeRows ?? []);
  instances['occurrenceCounts'] = jest.fn(async () => new Map());
  instances['list'] = jest.fn(async (_site: string, f: unknown) => ({
    items: opts.listRows ? opts.listRows(f as { startedFrom?: Date }) : [],
    next: null,
  }));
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
  const resolver = new ScopeResolver(
    hierarchyRepo as never,
    hierarchy as never,
    opts.links ? ({ list: jest.fn(async () => [...opts.links!]) } as never) : undefined,
  );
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
    { alarmEvalMs: opts.timers ? 1000 : 0 } as never,
    {
      list: jest.fn(async () => rules),
      create: jest.fn(),
    } as never,
    instances as never,
    incidents as never,
    {
      get: jest.fn(async (_site: string, key: string) => {
        if (opts.failSettingsGet && (key === HEARTBEAT_KEY || key === PENDING_KEY))
          throw new Error('database blip');
        if (opts.limits && key in opts.limits) return { value: { v: opts.limits[key] } };
        if (key === HELD_KEY) return opts.held ? { value: opts.held } : null;
        return key === 'contract_mdi_kw' && opts.contractMdiKw !== undefined
          ? { value: { v: opts.contractMdiKw } }
          : key === PENDING_KEY
            ? pendingValue && Array.isArray(pendingValue['windows'])
              ? { value: pendingValue }
              : null
            : key === HEARTBEAT_KEY
              ? opts.heartbeat === undefined
                ? null
                : { value: { v: opts.heartbeat } }
              : { v: 1 };
      }),
      put: jest.fn(async (_site: string, key: string, value: unknown) => {
        if (key === PENDING_KEY && opts.failPendingPut) throw new Error('database blip');
        opts.puts?.push([key, value]);
        if (key === PENDING_KEY) pendingValue = value as Record<string, unknown>;
      }),
    } as never,
    { get: jest.fn(async (k: string) => (k === 'incident_window_s' ? 120 : 300)) } as never,
    resolver,
    {
      listTags: jest.fn(
        async (id: string) =>
          opts.tags?.[id] ??
          (opts.noDemandTag?.includes(id)
            ? []
            : [{ key: 'p_dmd_present', unit: 'kW', meta: {} as Record<string, unknown> }]),
      ),
      eventsSince: jest.fn(async (_t: string, _i: string, kinds: readonly string[]) =>
        kinds.includes('line_down') && !kinds.includes('counter_reset')
          ? (opts.lineEvents ?? [])
          : [],
      ),
    } as never,
    { dataHealth: jest.fn(async () => []) } as never,
    live as never,
    {
      onPickup: (a: AlarmV2Dto) => {
        log.push('notify');
        opts.notified?.push([a.priority, a.id]);
        opts.notifiedDto?.push(a);
      },
      onIncidentOpen: (i: { title: string }) => {
        opts.notifiedIncidents?.push(i.title);
      },
    } as never,
    opts.history
      ? ({
          buckets: jest.fn(async (_pairs: unknown, from: Date, to: Date) =>
            opts.history!(from.getTime(), to.getTime()),
          ),
        } as never)
      : undefined,
    { waitingByDevice: jest.fn(async () => new Map(opts.jumps ?? [])) } as never,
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
    pendingValue: () => pendingValue,
    saved: () => savedListeners.forEach((l) => l()),
    device: (id: string, online: boolean) => relayListener.onDevice(id, online),
    feed: (device, tag, v) =>
      relayListener.onValue(device, tag, { v, q: 0, t: new Date(now.t).toISOString() }),
    provider: () => provider(),
    setRules: (r) => (rules = r),
    now,
  };
}

/** F-11: a site with one more meter, `m3`, switched off and replaced; it has nothing to do with the test's meters. */
const UNRELATED = () => ({
  devices: ['m1', 'm2', 'm3'],
  retired: ['m3'],
  links: [{ oldDeviceId: 'm3', newDeviceId: 'm9', undoneAt: null }],
});
const SITES = [
  ['', () => ({})],
  [', with an unrelated replaced meter', UNRELATED],
] as const;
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

const storedRow = (over: Record<string, unknown> = {}) => ({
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

    it('a drop-out caused by the rule going away is stored as rule_removed, a real clear is not (X3Q-P2R-06)', async () => {
      const f = await make();
      await step(f, 'm1', 'v_an', 150);
      const id = userFrames(f)[0]!.alarm.id;
      f.setRules([]);
      await f.host.requestRebuild();
      await f.host.flush();
      const removed = f.instances['dropout']!.mock.calls.find((c) => c[0] === id);
      expect(removed?.[3]).toBe('rule_removed');

      const g = await make();
      await step(g, 'm1', 'v_an', 150);
      const gid = userFrames(g)[0]!.alarm.id;
      await step(g, 'm1', 'v_an', 80);
      await g.host.flush();
      const cleared = g.instances['dropout']!.mock.calls.find((c) => c[0] === gid);
      expect(cleared).toBeDefined();
      expect(cleared).toHaveLength(3);
    });
  });

  describe('start-up', () => {
    const row = storedRow;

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
      // not a recovery: the stored clear says the rule or meter went away (X3Q-P2R-06)
      expect(f.instances['dropout']!.mock.calls[0]![3]).toBe('rule_removed');
      expect(f.host.liveOf('22222222-2222-4222-8222-222222222222')).toBeUndefined();
    });

    it('an active row the engine does not take over (retired meter) is closed as rule_removed (X3Q-P3-02)', async () => {
      const f = await make({ activeRows: [row()], retired: ['m1'] });
      const id = '22222222-2222-4222-8222-222222222222';
      expect(f.host.liveOf(id)).toBeUndefined();
      expect(f.instances['dropout']).toHaveBeenCalledTimes(1);
      // not a recovery: System Events must not read this clear as "restored"
      expect(f.instances['dropout']!.mock.calls[0]![3]).toBe('rule_removed');
      expect(f.instances['ack']).toHaveBeenCalledWith(
        id,
        expect.objectContaining({ note: expect.stringContaining('closed at start-up') }),
        null,
      );
    });

    it('closes incidents left open (incidents are not restored)', async () => {
      const f = await make({ openIncidents: [{ id: INC_ID, siteId: 's1' }] });
      expect(f.incidents['close']).toHaveBeenCalledWith(INC_ID, expect.any(Date));
    });

    it('closes a W5 row without a level on a levelled rule and opens exactly one fresh row', async () => {
      const f = await make({ activeRows: [row({ level: '' })] });
      const oldId = '22222222-2222-4222-8222-222222222222';
      expect(f.host.liveOf(oldId)).toBeUndefined();
      expect(f.instances['dropout']).toHaveBeenCalledWith(
        oldId,
        expect.any(Date),
        130,
        'startup_close',
      );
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

    it('a restored rule_unresolved alarm stores its new text when the reason changes after the restart', async () => {
      const rowId = '55555555-5555-4555-8555-555555555555';
      const unresolvedRule = (source?: unknown) =>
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
      const f = await make({
        rules: [unresolvedRule()],
        devices: ['m1'],
        nodes: [],
        activeRows: [
          row({
            id: rowId,
            kind: 'system',
            ruleId: systemRuleUuid('sys.rule_unresolved'),
            deviceId: RULE_ID,
            level: '',
            category: 'system_health',
            priority: 'info',
            tagKey: null,
            detail: { ruleName: 'No incomer (Total meter) measures the rule node' },
          }),
        ],
      });
      expect(f.host.liveOf(rowId)).toBeDefined();
      jest.spyOn((f.host as any).log, 'warn').mockImplementation(() => undefined);
      f.instances['pickup']!.mockClear();
      f.setRules([unresolvedRule({ mode: 'meter', deviceId: 'ghost' })]);
      f.saved();
      await f.host.requestRebuild();
      await f.host.flush();
      const calls = f.instances['pickup']!.mock.calls.map(
        (c) => c[0] as { id: string; detail: { ruleName: string } },
      );
      expect(calls.some((c) => c.id === rowId)).toBe(true);
      expect(calls.find((c) => c.id === rowId)!.detail.ruleName).toBe(
        'Pinned meter "ghost" does not exist in the site',
      );
    });

    describe('F-12a: line alarms after a restart', () => {
      const lineRowId = '77777777-7777-4777-8777-777777777777';
      const lineRow = () =>
        row({
          id: lineRowId,
          kind: 'system',
          ruleId: systemRuleUuid('sys.line_down'),
          deviceId: 'gw1',
          level: '',
          category: 'system_health',
          priority: 'high',
          tagKey: null,
          detail: { ruleName: 'Line or gateway down', source: 'gw1' },
        });
      const lineRow2 = (startedAt: number) => ({ ...lineRow(), startedAt: new Date(startedAt) });
      const ev = (id: string, t: number, kind: string, detail: unknown) => ({
        id,
        time: new Date(t).toISOString(),
        kind,
        device_id: null,
        detail,
      });
      const down = (id: string, t: number) =>
        ev(id, t, 'line_down', { connection: 'gw1', devices: ['m1', 'm2'] });
      const up = (id: string, t: number) => ev(id, t, 'line_restored', { connection: 'gw1' });
      const linePickups = (f: { instances: Record<string, jest.Mock> }) =>
        f.instances['pickup']!.mock.calls.filter(
          (c) => (c[0] as { ruleId: string }).ruleId === systemRuleUuid('sys.line_down'),
        ).length;

      it('the line came back while the API was down: the stored alarm is cleared from the event', async () => {
        const f = await make({
          devices: ['m1', 'm2'],
          activeRows: [lineRow()],
          lineEvents: [
            down('aaaaaaaa-0000-4000-8000-000000000001', T0 - 60_000),
            up('aaaaaaaa-0000-4000-8000-000000000002', T0 - 30_000),
          ],
        });
        const s = f.host.engine.snapshots().find((x) => x.ruleId === 'sys.line_down');
        expect(s?.state).toBe('rtn_unacked');
      });
      it('the line went down while the API was down: the alarm is raised from the event', async () => {
        const f = await make({
          devices: ['m1', 'm2'],
          lineEvents: [down('aaaaaaaa-0000-4000-8000-000000000003', T0 - 30_000)],
        });
        const s = f.host.engine.snapshots().find((x) => x.ruleId === 'sys.line_down');
        expect(s).toMatchObject({ deviceId: 'gw1', state: 'active_unacked' });
        expect(f.instances['pickup']).toHaveBeenCalled();
      });
      it('an outage that started and ended inside the week raises nothing at a restart (review)', async () => {
        const f = await make({
          devices: ['m1', 'm2'],
          lineEvents: [
            down('aaaaaaaa-0000-4000-8000-000000000011', T0 - 3 * 86_400_000),
            up('aaaaaaaa-0000-4000-8000-000000000012', T0 - 3 * 86_400_000 + 3_600_000),
          ],
        });
        expect(linePickups(f)).toBe(0);
        const s = f.host.engine.snapshots().find((x) => x.ruleId === 'sys.line_down');
        expect(s).toBeUndefined();
      });
      it('a collector restart after the outage, while the line is down: the open alarm stays, none is raised', async () => {
        const start = (id: string, t: number) =>
          ev(id, t, 'line_restored', { connection: 'gw1', start: true });
        const open = await make({
          devices: ['m1', 'm2'],
          activeRows: [lineRow()],
          lineEvents: [
            down('aaaaaaaa-0000-4000-8000-000000000013', T0 - 60_000),
            start('aaaaaaaa-0000-4000-8000-000000000014', T0 - 30_000),
          ],
        });
        // the start report is older than the grace limit at the next tick, but the alarm is still open now
        expect(open.host.engine.snapshots().find((x) => x.ruleId === 'sys.line_down')?.state).toBe(
          'active_unacked',
        );
        const none = await make({
          devices: ['m1', 'm2'],
          lineEvents: [
            down('aaaaaaaa-0000-4000-8000-000000000015', T0 - 60_000),
            start('aaaaaaaa-0000-4000-8000-000000000016', T0 - 30_000),
          ],
        });
        expect(linePickups(none)).toBe(0);
      });
      it('a removed connection (its meters are gone) is not raised again at a restart (review round 3)', async () => {
        const f = await make({
          devices: ['m3'],
          lineEvents: [down('aaaaaaaa-0000-4000-8000-000000000021', T0 - 86_400_000)],
        });
        expect(linePickups(f)).toBe(0);
      });
      it('a renamed connection is raised once, under the new name only (review round 3)', async () => {
        const f = await make({
          devices: ['m1', 'm2'],
          lineEvents: [
            ev('aaaaaaaa-0000-4000-8000-000000000022', T0 - 86_400_000, 'line_down', {
              connection: 'old',
              devices: ['m1', 'm2'],
            }),
            ev('aaaaaaaa-0000-4000-8000-000000000023', T0 - 86_400_000 + 60_000, 'line_restored', {
              connection: 'new',
              start: true,
            }),
            ev('aaaaaaaa-0000-4000-8000-000000000024', T0 - 86_400_000 + 120_000, 'line_down', {
              connection: 'new',
              devices: ['m1', 'm2'],
            }),
          ],
        });
        const picked = f.instances['pickup']!.mock.calls.map(
          (c) => c[0] as { ruleId: string; deviceId: string },
        ).filter((c) => c.ruleId === systemRuleUuid('sys.line_down'));
        expect(picked.map((c) => c.deviceId)).toEqual(['new']);
      });
      describe('renamed or removed while down (review rounds 3 and 4)', () => {
        const D = 86_400_000;
        const e = (n: number, t: number, kind: string, detail: unknown) =>
          ev(`aaaaaaaa-0000-4000-8000-0000000001${n}`, t, kind, detail);
        const downOf = (n: number, t: number, conn: string, devices: string[]) =>
          e(n, t, 'line_down', { connection: conn, devices });
        const startOf = (n: number, t: number, conn: string) =>
          e(n, t, 'line_restored', { connection: conn, start: true });
        const picked = (f: { instances: Record<string, jest.Mock> }): string[] =>
          f.instances['pickup']!.mock.calls.map((c) => c[0] as { ruleId: string; deviceId: string })
            .filter((c) => c.ruleId === systemRuleUuid('sys.line_down'))
            .map((c) => c.deviceId);

        it('REVIEW6: old down, renamed to new, new went down and recovered: nothing for old', async () => {
          const f = await make({
            devices: ['m1', 'm2'],
            lineEvents: [
              downOf(1, T0 - 3 * D, 'old', ['m1', 'm2']),
              startOf(2, T0 - 2 * D, 'new'),
              downOf(3, T0 - 2 * D + 60_000, 'new', ['m1', 'm2']),
              e(4, T0 - D, 'line_restored', { connection: 'new' }),
            ],
          });
          expect(picked(f)).toEqual([]);
        });
        it('REVIEW8: old down, then only a start report of new (the collector no longer has old)', async () => {
          const f = await make({
            devices: ['m1', 'm2'],
            lineEvents: [downOf(1, T0 - 3 * D, 'old', ['m1', 'm2']), startOf(2, T0 - 2 * D, 'new')],
          });
          expect(picked(f)).toEqual([]);
        });
        it('a line that reported its own start after the outage is unknown: with no open row nothing is raised', async () => {
          const f = await make({
            devices: ['m1', 'm2'],
            lineEvents: [
              downOf(1, T0 - 3 * D, 'gw1', ['m1', 'm2']),
              startOf(2, T0 - 2 * D, 'gw1'),
              startOf(3, T0 - 2 * D + 5_000, 'gw2'),
            ],
          });
          // gw1 was down when the collector restarted and has no open row: unknown, never raised from a start report
          expect(picked(f)).toEqual([]);
        });
        it('REVIEW7: a partial overlap is not a rename, both lines are raised', async () => {
          const f = await make({
            devices: ['m1', 'm2', 'm3', 'm4'],
            lineEvents: [
              downOf(1, T0 - 3_600_000, 'X', ['m1', 'm2']),
              downOf(2, T0 - 1_800_000, 'Y', ['m2', 'm3', 'm4']),
            ],
          });
          expect(picked(f).sort()).toEqual(['X', 'Y']);
        });
        it('a later down replaces an earlier one, never the other way round (M10)', async () => {
          const f = await make({
            devices: ['m1', 'm2'],
            lineEvents: [
              downOf(1, T0 - 3_600_000, 'older', ['m1', 'm2']),
              downOf(2, T0 - 1_800_000, 'newer', ['m1', 'm2']),
            ],
          });
          expect(picked(f)).toEqual(['newer']);
        });
      });
      it('S3b: start reports a few seconds apart do not drop a line that reported its own start', async () => {
        const f = await make({
          devices: ['m1', 'm2'],
          activeRows: [lineRow()],
          lineEvents: [
            down('aaaaaaaa-0000-4000-8000-000000000031', T0 - 3 * 86_400_000),
            ev('aaaaaaaa-0000-4000-8000-000000000032', T0 - 2 * 86_400_000, 'line_restored', {
              connection: 'gw1',
              start: true,
            }),
            ev(
              'aaaaaaaa-0000-4000-8000-000000000033',
              T0 - 2 * 86_400_000 + 5_000,
              'line_restored',
              {
                connection: 'gw2',
                start: true,
              },
            ),
          ],
        });
        expect(f.host.engine.snapshots().find((x) => x.ruleId === 'sys.line_down')?.state).toBe(
          'active_unacked',
        );
      });
      it('S4: the look-back reaches back to the oldest open line alarm, past a week', async () => {
        const D = 86_400_000;
        const f = await make({
          devices: ['m1', 'm2'],
          activeRows: [lineRow2(T0 - 10 * D)],
          lineEvents: [down('aaaaaaaa-0000-4000-8000-000000000034', T0 - 9 * D)],
        });
        const call = (f.host as any).history.eventsSince.mock.calls.find(
          (c: unknown[][]) => !(c[2] as string[]).includes('counter_reset'),
        );
        expect(Date.parse(call[0] as string)).toBeLessThanOrEqual(T0 - 10 * D);
        expect(f.host.engine.snapshots().find((x) => x.ruleId === 'sys.line_down')?.state).toBe(
          'active_unacked',
        );
      });
      it('S5b: a poll with a new event reconciles line alarms afterwards too', async () => {
        const f = await make({ devices: ['m1', 'm2'] });
        const eventsSince = (f.host as any).history.eventsSince as jest.Mock;
        eventsSince.mockResolvedValueOnce([
          {
            id: '44444444-4444-4444-8444-444444444445',
            time: new Date(T0 + 5000).toISOString(),
            kind: 'counter_reset',
            device_id: 'm1',
            detail: {},
          },
        ]);
        const spy = jest.spyOn(f.host.engine, 'reconcileLines');
        await f.host.pollEvents(f.now.t + 6000);
        expect(spy).toHaveBeenCalledTimes(1);
      });
      it('PROBE3: a folded meter alarm whose line ended while the API was down ends visible', async () => {
        const meterRow = row({
          id: '88888888-8888-4888-8888-888888888888',
          kind: 'comm_loss',
          ruleId: systemRuleUuid('sys.comm_lost'),
          deviceId: 'm1',
          level: '',
          category: 'system_health',
          priority: 'high',
          tagKey: null,
          direction: 'lost',
          suppressed: true,
          detail: { ruleName: 'Meter communication lost' },
        });
        const f = await make({ devices: ['m1', 'm2'], activeRows: [meterRow] });
        await f.host.flush();
        expect(f.instances['setSuppressed']).toHaveBeenCalledWith(
          '88888888-8888-4888-8888-888888888888',
          false,
          expect.any(Date),
        );
      });
      it.each(SITES)(
        'G3: an outage that ended minutes before the start keeps the data-health alarms of its meters folded%s',
        async (_, site) => {
          const healthRow = (id: string, dev: string) =>
            row({
              id,
              kind: 'data_health',
              ruleId: systemRuleUuid('sys.data_health'),
              deviceId: dev,
              level: '',
              category: 'system_health',
              priority: 'medium',
              tagKey: null,
              direction: 'low',
              suppressed: true,
              detail: { ruleName: 'Data health below 90 % (1 h)' },
            });
          const f = await make({
            devices: ['m1', 'm2'],
            ...site(),
            activeRows: [
              healthRow('99999999-9999-4999-8999-999999999991', 'm1'),
              healthRow('99999999-9999-4999-8999-999999999992', 'm2'),
            ],
            lineEvents: [
              down('aaaaaaaa-0000-4000-8000-000000000021', T0 - 20 * 60_000),
              up('aaaaaaaa-0000-4000-8000-000000000022', T0 - 8 * 60_000),
            ],
          });
          await f.host.flush();
          // still folded: nothing unsuppressed, so no flicker of per-meter alarms after the restart
          expect(f.instances['setSuppressed']).not.toHaveBeenCalledWith(
            expect.any(String),
            false,
            expect.any(Date),
          );
          const m1 = f.host.engine
            .snapshots()
            .find((x) => x.ruleId === 'sys.data_health' && x.deviceId === 'm1');
          expect(m1?.suppressed).toBe(true);
        },
      );
      it.each(SITES)(
        'P3: a collector start report after the outage ended does not wipe the data gap%s',
        async (_, site) => {
          const healthRow = row({
            id: '99999999-9999-4999-8999-999999999994',
            kind: 'data_health',
            ruleId: systemRuleUuid('sys.data_health'),
            deviceId: 'm1',
            level: '',
            category: 'system_health',
            priority: 'medium',
            tagKey: null,
            direction: 'low',
            suppressed: true,
            detail: { ruleName: 'Data health below 90 % (1 h)' },
          });
          const f = await make({
            devices: ['m1', 'm2'],
            ...site(),
            activeRows: [healthRow],
            lineEvents: [
              down('aaaaaaaa-0000-4000-8000-000000000031', T0 - 20 * 60_000),
              ev('aaaaaaaa-0000-4000-8000-000000000032', T0 - 14 * 60_000, 'line_down', {
                connection: 'gw1',
                devices: ['m1', 'm2'],
              }),
              up('aaaaaaaa-0000-4000-8000-000000000033', T0 - 8 * 60_000),
              ev('aaaaaaaa-0000-4000-8000-000000000034', T0 - 5 * 60_000, 'line_restored', {
                connection: 'gw1',
                start: true,
              }),
            ],
          });
          await f.host.flush();
          expect(f.instances['setSuppressed']).not.toHaveBeenCalledWith(
            expect.any(String),
            false,
            expect.any(Date),
          );
        },
      );
      it('M12: the rebuilt gap starts at the first line_down of the outage, across a collector restart', async () => {
        const f = await make({ devices: ['m1', 'm2'], lineEvents: [] });
        const spy = jest.spyOn(f.host.engine, 'applyGap');
        (
          f.host as unknown as { history: { eventsSince: jest.Mock } }
        ).history.eventsSince.mockResolvedValue([
          down('aaaaaaaa-0000-4000-8000-000000000041', T0 - 20 * 60_000),
          ev('aaaaaaaa-0000-4000-8000-000000000042', T0 - 15 * 60_000, 'line_restored', {
            connection: 'gw1',
            start: true,
          }),
          ev('aaaaaaaa-0000-4000-8000-000000000043', T0 - 14 * 60_000, 'line_down', {
            connection: 'gw1',
            devices: ['m1', 'm2'],
          }),
          up('aaaaaaaa-0000-4000-8000-000000000044', T0 - 8 * 60_000),
        ]);
        await (f.host as unknown as { reconcileLines(n: number): Promise<void> }).reconcileLines(
          T0,
        );
        expect(spy).toHaveBeenCalledWith(
          'gw1',
          ['m1', 'm2'],
          T0 - 20 * 60_000,
          T0 - 8 * 60_000,
          T0,
        );
      });
      it('G3: an outage that ended more than an hour before the start folds nothing', async () => {
        const f = await make({
          devices: ['m1', 'm2'],
          activeRows: [
            row({
              id: '99999999-9999-4999-8999-999999999993',
              kind: 'data_health',
              ruleId: systemRuleUuid('sys.data_health'),
              deviceId: 'm1',
              level: '',
              category: 'system_health',
              priority: 'medium',
              tagKey: null,
              direction: 'low',
              suppressed: true,
              detail: { ruleName: 'Data health below 90 % (1 h)' },
            }),
          ],
          lineEvents: [
            down('aaaaaaaa-0000-4000-8000-000000000023', T0 - 3 * 3_600_000),
            up('aaaaaaaa-0000-4000-8000-000000000024', T0 - 2 * 3_600_000),
          ],
        });
        await f.host.flush();
        expect(f.instances['setSuppressed']).toHaveBeenCalledWith(
          '99999999-9999-4999-8999-999999999993',
          false,
          expect.any(Date),
        );
      });
      it('S5: the event poll also reconciles line alarms when there is no new event', async () => {
        const f = await make({ devices: ['m1', 'm2'] });
        const spy = jest.spyOn(f.host.engine, 'reconcileLines');
        await f.host.pollEvents(f.now.t + 6000);
        expect(spy).toHaveBeenCalled();
      });
      it('a stored line alarm no event explains, or whose meters are gone, is ended', async () => {
        const noEvent = await make({ devices: ['m1', 'm2'], activeRows: [lineRow()] });
        expect(
          noEvent.host.engine.snapshots().find((x) => x.ruleId === 'sys.line_down')?.state,
        ).toBe('rtn_unacked');
        const removed = await make({
          devices: ['m3'],
          activeRows: [lineRow()],
          lineEvents: [down('aaaaaaaa-0000-4000-8000-000000000004', T0 - 30_000)],
        });
        expect(
          removed.host.engine.snapshots().find((x) => x.ruleId === 'sys.line_down')?.state,
        ).toBe('rtn_unacked');
      });
      it('a line still down after the restart stays active', async () => {
        const f = await make({
          devices: ['m1', 'm2'],
          activeRows: [lineRow()],
          lineEvents: [down('aaaaaaaa-0000-4000-8000-000000000005', T0 - 60_000)],
        });
        expect(f.host.engine.snapshots().find((x) => x.ruleId === 'sys.line_down')?.state).toBe(
          'active_unacked',
        );
      });
    });

    it('a failed tag lookup is not cached: the next rebuild asks again', async () => {
      const f = await make({
        rules: [
          ruleRec({
            kind: 'demand_mdi',
            doc: {
              schemaVersion: 1,
              id: RULE_ID,
              type: 'demand_mdi',
              name: 'D',
              enabled: true,
              priority: 'high',
              scope: { kind: 'all' },
              delayOnS: 0,
              delayOffS: 0,
            },
          }),
        ],
        devices: ['m1'],
        nodes: [
          {
            id: 'site',
            parentId: null,
            kind: 'site',
            name: 'site',
            deviceId: null,
            isTotal: false,
            sortOrder: 0,
            path: '/site/',
            depth: 0,
          },
          {
            id: 'i',
            parentId: 'site',
            kind: 'meter',
            name: 'i',
            deviceId: 'm1',
            isTotal: true,
            sortOrder: 0,
            path: '/site/i/',
            depth: 0,
          },
        ],
      });
      const listTags = (f.host as any).history.listTags as jest.Mock;
      jest.spyOn((f.host as any).log, 'warn').mockImplementation(() => undefined);
      (f.host as any).tagKeysCache.clear();
      listTags.mockReset();
      listTags.mockRejectedValueOnce(new Error('db blip'));
      await f.host.requestRebuild();
      expect(listTags.mock.calls.length).toBeGreaterThanOrEqual(1);
      const n = listTags.mock.calls.length;
      listTags.mockResolvedValue([{ key: 'p_dmd_present', unit: 'kW', meta: {} }]);
      await f.host.requestRebuild();
      expect(listTags.mock.calls.length).toBeGreaterThan(n); // asked again, not served from a cache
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

  describe('F-9: writes while the database is away', () => {
    const away = (code?: string, message = 'connect failed') =>
      Object.assign(new Error(message), code ? { code } : {});
    const enqueue = (f: Fixture, label: string, run: () => Promise<unknown>) =>
      (f.host as any).enqueue(label, run);
    const quiet = (f: Fixture) => ({
      warn: jest.spyOn((f.host as any).log, 'warn').mockImplementation(() => undefined),
      error: jest.spyOn((f.host as any).log, 'error').mockImplementation(() => undefined),
    });
    const writeFailurePickups = (f: Fixture) =>
      f.instances['pickup']!.mock.calls.filter(
        (c) => c[0].detail?.ruleName === 'Alarm write failures',
      );
    const heartbeats = (puts: [string, unknown][]) => puts.filter((p) => p[0] === HEARTBEAT_KEY);

    it.each([
      ['refused', away('ECONNREFUSED')],
      ['reset', away('ECONNRESET')],
      ['ENETUNREACH', away('ENETUNREACH')],
      ['ENETDOWN', away('ENETDOWN')],
      ['ENETRESET', away('ENETRESET')],
      ['ECONNABORTED', away('ECONNABORTED')],
      ['ENOTCONN', away('ENOTCONN')],
      ['ENOBUFS', away('ENOBUFS')],
      ['EADDRNOTAVAIL', away('EADDRNOTAVAIL')],
      ['EHOSTDOWN', away('EHOSTDOWN')],
      ['EACCES', away('EACCES')],
      ['EPERM', away('EPERM')],
      ['EMFILE', away('EMFILE')],
      ['ENFILE', away('ENFILE')],
      ['shutting down', away('57P01')],
      ['too many connections', away('53300')],
      ['connection failure', away('08006')],
      ['serialisation', away('40001')],
      ['deadlock', away('40P01')],
      ['statement timeout', away('57014')],
      ['no answer', away(undefined, 'Query read timeout')],
      ['line gone', away(undefined, 'Connection terminated unexpectedly')],
      ['pool wait', away(undefined, 'timeout exceeded when trying to connect')],
      ['SQL Server socket', away('ESOCKET')],
      ['wrong password', away('28P01')],
      ['may not sign in', away('28000')],
      ['no right to the database', away('42501', 'permission denied for database "ems"')],
      ['unknown database', away('3D000')],
      ['read-only database', away('25006')],
      ['SQL Server sign-in', away('ELOGIN')],
    ])('%s never counts towards the 6 tries, and order is kept', async (_name, error) => {
      jest.useFakeTimers({ now: T0 });
      const f = await make();
      quiet(f);
      let down = true;
      const done: string[] = [];
      for (const name of ['first', 'second'])
        enqueue(f, name, async () => {
          if (down) throw error;
          done.push(name);
        });
      await jest.advanceTimersByTimeAsync(12 * 3600_000);
      expect(f.host.deadLettered()).toBe(0);
      expect(done).toEqual([]);
      down = false;
      await jest.advanceTimersByTimeAsync(30_000);
      expect(done).toEqual(['first', 'second']);
    });

    it.each([
      ['no right on a table', away('42501', 'permission denied for table alarm')],
      ['missing table', away('42P01', 'relation "app.alarm" does not exist')],
    ])('%s is given up after 6 tries, with one record', async (_name, error) => {
      jest.useFakeTimers({ now: T0 });
      const f = await make();
      quiet(f);
      const write = jest.fn(async () => {
        throw error;
      });
      enqueue(f, 'w', write);
      await jest.advanceTimersByTimeAsync(120_000);
      expect(write).toHaveBeenCalledTimes(6);
      expect(f.host.deadLettered()).toBe(1);
      expect(writeFailurePickups(f)).toHaveLength(1);
    });

    const full = (f: Fixture) =>
      Object.assign(f.host.limits, { hardCap: 3, stepCap: 100, maxExtreme: 4 });
    /** One whole alarm (raised and ended) as the queue gets it. */
    const episode = (f: Fixture, id: string) => {
      (f.host as any).enqueueState(id, 'pickup', `pickup ${id}`, async () => undefined);
      (f.host as any).enqueueState(id, 'dropout', `dropout ${id}`, async () => undefined);
    };

    it.each([
      ['an ended alarm was thrown out', (f: Fixture) => episode(f, 'e4')],
      [
        'a new write was refused',
        (f: Fixture) => {
          for (const n of ['a', 'b', 'c', 'd']) enqueue(f, n, async () => undefined);
        },
      ],
    ])(
      'after %s the sign of life stays until the lost time is on record',
      async (_name, overflow) => {
        const puts: [string, unknown][] = [];
        const opts = { puts, history: () => [], heartbeat: T0 - 600_000, failPendingPut: false };
        const f = await make(opts);
        const log = quiet(f);
        f.now.t += 3600_000;
        full(f);
        for (const id of ['e1', 'e2', 'e3']) episode(f, id);
        overflow(f);
        await f.host.flush();
        expect(f.host.queued()).toBe(0);
        // the record cannot be written: no sign of life either
        opts.failPendingPut = true;
        puts.length = 0;
        await f.host.writeHeartbeat();
        expect(puts).toEqual([]);
        opts.failPendingPut = false;
        await f.host.writeHeartbeat();
        expect(puts.map((p) => p[0])).toEqual([PENDING_KEY, HEARTBEAT_KEY]);
        expect((puts[0]![1] as any).windows).toEqual([{ from: T0 - 600_000, to: T0 + 3600_000 }]);
        expect((puts[1]![1] as any).v).toBe(T0 + 3600_000 + 1);
        const plain = log.error.mock.calls.filter((c) =>
          /alarm records are being lost/.test(String(c[0])),
        );
        expect(plain).toHaveLength(1);
        expect(plain[0]![0]).toMatch(/restart the API service/);
        // raised once for the loss, and ended when the queue was empty
        expect(writeFailurePickups(f)).toHaveLength(1);
      },
    );

    describe('one record that never goes through', () => {
      const bad = () => away('57014', 'canceling statement due to statement timeout');
      const pickup = (f: Fixture, id: string, key: string, run: () => Promise<unknown>) =>
        (f.host as any).enqueueState(id, 'pickup', `pickup ${key}`, run);
      /** Time passes, for the engine's clock and the timers alike. */
      const pass = async (f: Fixture, minutes: number) => {
        for (let i = 0; i < minutes * 2; i++) {
          f.now.t += 30_000;
          await jest.advanceTimersByTimeAsync(30_000);
        }
      };
      const start = async () => {
        jest.useFakeTimers({ now: T0 });
        const f = await make();
        quiet(f);
        const done: string[] = [];
        const stored = (name: string) => async () => void done.push(name);
        return { f, done, stored };
      };

      it('is passed after 10 minutes by another alarm, and only then counts its 6 tries', async () => {
        const { f, done, stored } = await start();
        const stuck = jest.fn(async () => {
          throw bad();
        });
        pickup(f, 'a', 'k1', stuck);
        pickup(f, 'b', 'k2', stored('k2'));
        await pass(f, 9);
        expect(done).toEqual([]);
        expect(f.host.deadLettered()).toBe(0);
        await pass(f, 10);
        expect(done).toEqual(['k2']);
        expect(f.host.deadLettered()).toBe(1);
        expect(f.host.queued()).toBe(0);
      });

      it('never lets a later write of its own alarm, or an incident, go first', async () => {
        const { f, done, stored } = await start();
        let fixed = false;
        // (the engine's own "Alarm write failures" alarm is another record too: held like the rest)
        f.instances['pickup']!.mockImplementation(async () => {
          if (!fixed) throw bad();
          return { kind: 'existing', alarm: storedRow() };
        });
        pickup(f, 'a', 'k1', async () => {
          if (!fixed) throw bad();
          done.push('first');
        });
        enqueue(f, 'incident open i1', stored('incident'));
        pickup(f, 'b', 'k1', stored('second'));
        await pass(f, 60);
        expect(done).toEqual([]);
        fixed = true;
        await pass(f, 1);
        expect(done.slice(0, 3)).toEqual(['first', 'incident', 'second']);
      });

      const change = (f: Fixture, id: string, key: string, run: () => Promise<unknown>) =>
        (f.host as any).enqueueState(id, 'dropout', `dropout ${key}`, run);

      it('is not proven by a new row when it is a change: stored rows may be locked (F-9)', async () => {
        const { f, done, stored } = await start();
        change(f, 'a', 'k1', async () => {
          throw bad();
        });
        pickup(f, 'b', 'k2', stored('k2'));
        await pass(f, 60);
        expect(f.host.deadLettered()).toBe(0);
        expect(done).toEqual([]);
      });

      it('is proven for a change by another change', async () => {
        const { f, done, stored } = await start();
        change(f, 'a', 'k1', async () => {
          throw bad();
        });
        change(f, 'b', 'k2', stored('k2'));
        await pass(f, 30);
        expect(f.host.deadLettered()).toBe(1);
        expect(done).toEqual(['k2']);
      });

      it("is never proven by the engine's own record of the failure", async () => {
        const { f } = await start();
        pickup(f, 'a', 'k1', async () => {
          throw bad();
        });
        await pass(f, 60);
        expect(f.host.deadLettered()).toBe(0);
      });

      it('loses its proof at another kind of error', async () => {
        const { f } = await start();
        let proofs = 0;
        let refused = false;
        pickup(f, 'a', 'k1', async () => {
          if (proofs > 0 && !refused) {
            refused = true;
            throw away('ECONNREFUSED');
          }
          throw bad();
        });
        pickup(f, 'b', 'k2', async () => void (proofs += 1));
        await pass(f, 60);
        expect(refused).toBe(true);
        expect(f.host.deadLettered()).toBe(0);
      });

      it('is tried again before the other one that failed too', async () => {
        const { f } = await start();
        const tried: string[] = [];
        for (const [id, key] of [
          ['a', 'k1'],
          ['b', 'k2'],
        ] as const)
          pickup(f, id, key, async () => {
            tried.push(key);
            throw bad();
          });
        await pass(f, 20);
        const first = tried.indexOf('k2');
        expect(first).toBeGreaterThan(0);
        expect(tried[first + 1]).toBe('k1');
      });

      it('thrown out while the other one runs, takes no good record with it', async () => {
        const { f, done, stored } = await start();
        f.instances['touch']!.mockImplementation(async () => {
          throw bad();
        });
        (f.host as any).enqueueTouch('k1', 'a', 1);
        let once = false;
        pickup(f, 'b', 'k2', async () => {
          if (!once) {
            once = true;
            // what a full queue does to a value refresh
            (f.host as any).queue.splice(1, 1);
            throw bad();
          }
          done.push('k2');
        });
        enqueue(f, 'w', stored('w'));
        await pass(f, 20);
        expect(done).toEqual(['k2', 'w']);
      });

      it.each([
        ['the other one fails the same way (the alarm table is held up)', bad()],
        ['the other one finds the database gone', away('ECONNREFUSED')],
      ])('counts nothing when %s', async (_name, error) => {
        const { f, done, stored } = await start();
        let held = true;
        f.instances['pickup']!.mockImplementation(async () => {
          if (held) throw error;
          return { kind: 'existing', alarm: storedRow() };
        });
        const write = (name: string, e: Error) => async () => {
          if (held) throw e;
          done.push(name);
        };
        pickup(f, 'a', 'k1', write('k1', bad()));
        pickup(f, 'b', 'k2', write('k2', error));
        enqueue(f, 'w', stored('w'));
        await pass(f, 120);
        expect(f.host.deadLettered()).toBe(0);
        expect(done).toEqual([]);
        held = false;
        await pass(f, 1);
        expect(done.slice(0, 3).sort()).toEqual(['k1', 'k2', 'w']);
      });
    });

    it('after a write given up for an error that can be repaired the time goes on record, in one window that grows', async () => {
      const puts: [string, unknown][] = [];
      const opts = { puts, history: () => [], heartbeat: T0 - 600_000 };
      jest.useFakeTimers({ now: T0 });
      const f = await make(opts);
      quiet(f);
      const windows = () =>
        puts.filter((p) => p[0] === PENDING_KEY).map((p) => (p[1] as any).windows);
      const lose = async () => {
        f.now.t += 3600_000;
        enqueue(f, 'pickup k', async () => {
          throw away('42501', 'permission denied for table alarm');
        });
        await jest.advanceTimersByTimeAsync(120_000);
        expect(f.host.queued()).toBe(0);
        await f.host.writeHeartbeat();
      };
      puts.length = 0;
      await lose();
      await lose();
      expect(f.host.deadLettered()).toBe(2);
      const last = windows().at(-1)!;
      expect(last).toHaveLength(1);
      expect(last[0].to).toBe(f.now.t);
      expect(last[0].from).toBeLessThanOrEqual(T0);
    });

    it.each([
      ['72 hours after the first', 72 * 3600_000, 0],
      ['2 hours after the first', 2 * 3600_000, 0],
      ['half an hour after it, but ending more than 24 hours after it began', 1800_000, 30],
    ])('a loss %s gets a window of its own', async (_name, alive, silentHours) => {
      const puts: [string, unknown][] = [];
      jest.useFakeTimers({ now: T0 });
      const opts = { puts, history: () => [], heartbeat: T0 - 600_000 };
      const f = await make(opts);
      quiet(f);
      const lose = async () => {
        enqueue(f, 'pickup k', async () => {
          throw away('42501', 'permission denied for table alarm');
        });
        await jest.advanceTimersByTimeAsync(120_000);
        await f.host.writeHeartbeat();
      };
      /** A beat, which the next read of the sign of life returns. */
      const beat = async () => {
        await f.host.writeHeartbeat();
        const last = puts.filter((p) => p[0] === HEARTBEAT_KEY).at(-1)!;
        opts.heartbeat = (last[1] as { v: number }).v;
      };
      f.now.t += 3600_000;
      puts.length = 0;
      await lose();
      f.now.t += alive;
      await beat();
      f.now.t += silentHours * 3600_000 + 120_000;
      await lose();
      const windows = puts.filter((p) => p[0] === PENDING_KEY).map((p) => (p[1] as any).windows);
      expect(windows.at(-1)).toHaveLength(2);
    });

    it('a later alarm of an incident whose opening was given up opens it then', async () => {
      jest.useFakeTimers({ now: T0 });
      const f = await make({ devices: ['m1', 'm2'] });
      quiet(f);
      const incidents = new Set<unknown>();
      let refused = true;
      f.incidents['create']!.mockImplementation(async (i: { id: unknown }) => {
        if (refused) throw away('42501', 'permission denied for table incident');
        incidents.add(i.id);
      });
      f.incidents['attach']!.mockImplementation(async (id: unknown) =>
        incidents.has(id) ? {} : null,
      );
      f.incidents['get'] = jest.fn(async (id: unknown) => (incidents.has(id) ? {} : null));
      let stored = true;
      f.instances['get'] = jest.fn(async () => (stored ? {} : null));
      await step(f, 'm1', 'v_an', 150);
      await jest.advanceTimersByTimeAsync(120_000);
      expect(f.host.deadLettered()).toBe(1);
      refused = false;
      await step(f, 'm2', 'v_an', 150);
      await jest.advanceTimersByTimeAsync(1000);
      expect(incidents.size).toBe(1);
      expect(f.incidents['attach']!.mock.calls.at(-1)![0]).toBe([...incidents][0]);
      await expect(f.incidents['attach']!.mock.results.at(-1)!.value).resolves.toEqual({});

      // no incident is opened for an alarm that has no row itself
      incidents.clear();
      stored = false;
      await step(f, 'm1', 'v_an', 100);
      await step(f, 'm1', 'v_an', 150);
      await jest.advanceTimersByTimeAsync(1000);
      expect(incidents.size).toBe(0);
    });

    it('a write that can never succeed puts no time on record', async () => {
      const puts: [string, unknown][] = [];
      jest.useFakeTimers({ now: T0 });
      const f = await make({ puts, history: () => [], heartbeat: T0 - 600_000 });
      quiet(f);
      puts.length = 0;
      enqueue(f, 'pickup k', async () => {
        throw away('23503', 'violates foreign key constraint');
      });
      await jest.advanceTimersByTimeAsync(1000);
      await f.host.writeHeartbeat();
      expect(puts.filter((p) => p[0] === PENDING_KEY)).toEqual([]);
    });

    describe('the sign of life and a slow database', () => {
      const hang = () => new Promise<never>(() => undefined);
      const beat = async (f: Fixture, puts: [string, unknown][]) => {
        puts.length = 0;
        await f.host.writeHeartbeat();
        return heartbeats(puts).map((p) => (p[1] as { v: number }).v);
      };
      const M = 60_000;

      it('does not pass the oldest write that still waits, and is not skipped', async () => {
        const puts: [string, unknown][] = [];
        const f = await make({ puts });
        await f.host.flush();
        f.now.t = T0 + 10 * M + 40_000;
        enqueue(f, 'slow', hang);
        f.now.t += 5 * M;
        enqueue(f, 'behind it', hang);
        (f.host as any).enqueueState('a1', 'pickup', 'pickup a', hang);
        f.now.t += 5 * M;
        (f.host as any).enqueueState('a1', 'dropout', 'dropout a', hang);
        const [v] = await beat(f, puts);
        expect(v).toBeLessThan(T0 + 10 * M + 40_000);
        expect(v).toBeGreaterThanOrEqual(T0 + 10 * M - 1);
        expect(await beat(f, puts)).toEqual([v]);
      });

      it('stays before the breach of a delayed alarm queued behind another write', async () => {
        const puts: [string, unknown][] = [];
        const f = await make({ puts });
        await f.host.flush();
        f.now.t = T0 + 10 * M;
        enqueue(f, 'first', hang);
        (f.host as any).enqueueState('a1', 'pickup', 'pickup a', hang, { since: T0 + 3 * M + 5 });
        expect(await beat(f, puts)).toEqual([T0 + 3 * M - 1]);
      });

      it('moves on to the next one in turn, and to now when nothing waits', async () => {
        const puts: [string, unknown][] = [];
        const f = await make({ puts });
        await f.host.flush();
        let free!: () => void;
        f.now.t = T0 + 10 * M;
        enqueue(f, 'first', () => new Promise<void>((r) => (free = r)));
        f.now.t = T0 + 20 * M;
        enqueue(f, 'second', hang);
        await new Promise((r) => setTimeout(r, 10));
        free();
        await new Promise((r) => setTimeout(r, 10));
        const [v] = await beat(f, puts);
        expect(v).toBeGreaterThanOrEqual(T0 + 19 * M);
        expect(v).toBeLessThan(T0 + 20 * M);
      });
    });

    it('pauses longer each time, never more than 30 s', async () => {
      jest.useFakeTimers({ now: T0 });
      const f = await make();
      quiet(f);
      const at: number[] = [];
      enqueue(f, 'w', async () => {
        at.push(Date.now());
        throw away('ECONNREFUSED');
      });
      await jest.advanceTimersByTimeAsync(10 * 60_000);
      const gaps = at.slice(1).map((t, i) => t - at[i]!);
      expect(gaps.length).toBeGreaterThan(20);
      expect(Math.max(...gaps)).toBe(Math.min(10 * 2 ** (gaps.length - 1), 30_000));
      expect(gaps[1]).toBeGreaterThan(gaps[0]!);
    });

    it('a write that can never succeed gives one record and its full text, and blocks nothing', async () => {
      jest.useFakeTimers({ now: T0 });
      const f = await make();
      const log = quiet(f);
      let ran = false;
      enqueue(f, 'bad value', async () => {
        throw Object.assign(new Error('value out of range: overflow'), {
          code: '22003',
          detail: 'column peak_value',
        });
      });
      enqueue(f, 'after', async () => {
        ran = true;
      });
      await jest.advanceTimersByTimeAsync(1000);
      expect(ran).toBe(true);
      expect(f.host.deadLettered()).toBe(1);
      expect(writeFailurePickups(f)).toHaveLength(1);
      expect(log.error).toHaveBeenCalledWith(
        expect.stringMatching(/bad value.*22003.*value out of range: overflow.*column peak_value/),
      );
      // cleared once the queue is empty, so it is one record and not an alarm that stays on
      expect(f.instances['dropout']).toHaveBeenCalledTimes(1);
    });

    it('the record of a given-up write cannot raise itself again', async () => {
      jest.useFakeTimers({ now: T0 });
      const f = await make();
      quiet(f);
      f.instances['pickup']!.mockRejectedValue(away('23514', 'check violated'));
      enqueue(f, 'bad', async () => {
        throw away('22P02', 'bad input');
      });
      await jest.advanceTimersByTimeAsync(60_000);
      expect(writeFailurePickups(f)).toHaveLength(1);
      expect(f.host.queued()).toBe(0);
    });

    it('the tries of one step of an alarm are not counted against the next', async () => {
      jest.useFakeTimers({ now: T0 });
      const f = await make();
      quiet(f);
      const flaky = () => {
        let left = 4;
        return jest.fn(async () => {
          if (left-- > 0) throw new Error('odd');
        });
      };
      const [a, b] = [flaky(), flaky()];
      (f.host as any).enqueueState('a1', 'pickup', 'pickup a', a);
      (f.host as any).enqueueState('a1', 'dropout', 'dropout a', b);
      await jest.advanceTimersByTimeAsync(60_000);
      expect(f.host.deadLettered()).toBe(0);
      expect(b).toHaveBeenCalledTimes(5);
    });

    it('stores the start and the end that happened, not the time of writing', async () => {
      jest.useFakeTimers({ now: T0 });
      const f = await make();
      quiet(f);
      let down = true;
      for (const n of ['pickup', 'dropout'])
        f.instances[n]!.mockImplementation(async (i: any) => {
          if (down) throw away('ECONNREFUSED');
          return n === 'pickup' ? { kind: 'opened', alarm: { id: i.id } } : null;
        });
      await step(f, 'm1', 'v_an', 150);
      const started = f.now.t;
      await step(f, 'm1', 'v_an', 50);
      const ended = f.now.t;
      f.now.t += 3600_000;
      await jest.advanceTimersByTimeAsync(3600_000);
      down = false;
      await jest.advanceTimersByTimeAsync(31_000);
      const own = f.instances['pickup']!.mock.calls.filter((c) => c[0].ruleId === RULE_ID);
      expect(own.at(-1)![0].at.getTime()).toBe(started);
      const id = own.at(-1)![0].id;
      const dropped = f.instances['dropout']!.mock.calls.filter((c) => c[0] === id);
      expect(dropped.at(-1)![1].getTime()).toBe(ended);
    });

    it('writes no sign of life while writes are waiting, on the timer or at a stop', async () => {
      const puts: [string, unknown][] = [];
      const f = await make({ puts });
      const log = quiet(f);
      enqueue(f, 'w', async () => {
        throw away('ECONNREFUSED');
      });
      await new Promise((r) => setTimeout(r, 50));
      puts.length = 0;
      await f.host.writeHeartbeat();
      expect(heartbeats(puts)).toEqual([]);
      await f.host.onModuleDestroy();
      expect(heartbeats(puts)).toEqual([]);
      expect(log.error).toHaveBeenCalledWith(
        expect.stringMatching(/[1-9]\d* alarm writes were not stored/),
      );
    }, 15_000);

    it('a stop tries again at once: a database that is back gets the writes and the sign of life', async () => {
      const puts: [string, unknown][] = [];
      const f = await make({ puts });
      quiet(f);
      f.host.retryBaseMs = 60_000;
      let down = true;
      let stored = false;
      enqueue(f, 'w', async () => {
        if (down) throw away('ECONNREFUSED');
        stored = true;
      });
      await new Promise((r) => setTimeout(r, 50));
      down = false;
      puts.length = 0;
      await f.host.onModuleDestroy();
      expect(stored).toBe(true);
      expect(heartbeats(puts)).toHaveLength(1);
    }, 15_000);

    it('closes an incident at the time it ended, however late it is written', async () => {
      jest.useFakeTimers({ now: T0 });
      const f = await make();
      quiet(f);
      let down = true;
      enqueue(f, 'blocker', async () => {
        if (down) throw away('ECONNREFUSED');
      });
      const ended = f.now.t;
      (f.host as any).onIncident(
        {
          kind: 'incident',
          op: 'close',
          incident: {
            id: INC_ID,
            siteId: 's1',
            signature: 'x',
            category: 'power_quality',
            title: 't',
            startedAt: T0 - 1000,
            endedAt: null,
            maxPriority: 'high',
            alarmCount: 1,
            deviceCount: 1,
          },
        },
        false,
      );
      f.now.t += 3600_000;
      down = false;
      await jest.advanceTimersByTimeAsync(31_000);
      expect(f.incidents['close']!.mock.calls.at(-1)![1].getTime()).toBe(ended);
    });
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
    small(f);
    (f.host as any).enqueue('stuck', () => new Promise(() => undefined));
    for (let i = 0; i < CAP + 5; i++) (f.host as any).enqueue(`w${i}`, async () => undefined);
    expect(f.host.queued()).toBe(CAP);
    expect(f.host.droppedWrites()).toBeGreaterThanOrEqual(5);
  });

  it('the production queue limits are 100k jobs, 400k steps and 16 history extremes', async () => {
    expect(QUEUE_HARD_CAP).toBe(100_000);
    expect(QUEUE_STEP_CAP).toBe(400_000);
    expect(MAX_EXTREME_HISTORY).toBe(16);
    const f = await make();
    expect(f.host.limits).toEqual({ hardCap: 100_000, stepCap: 400_000, maxExtreme: 16 });
    expect(DEFAULT_QUEUE_LIMITS).toEqual(f.host.limits);
  });

  describe('per-alarm coalescing of the write queue', () => {
    /** Blocks the queue head until `release()`: everything queued meanwhile waits. */
    const gate = async (f: Fixture) => {
      await f.host.flush();
      let release!: () => void;
      const open = new Promise<void>((r) => (release = r));
      (f.host as any).enqueue('gate', () => open);
      await new Promise((r) => setImmediate(r)); // the gate job is running now
      return release;
    };

    it('keeps one job per alarm: pick-up, ack and drop-out are merged, each with its real time', async () => {
      const f = await make();
      const release = await gate(f);
      for (const n of ['pickup', 'ack', 'dropout', 'recordExtreme']) f.instances[n]!.mockClear();
      await step(f, 'm1', 'v_an', 150); // pick-up
      const tPick = f.now.t;
      await step(f, 'm1', 'v_an', 160);
      await step(f, 'm1', 'v_an', 170);
      const snap = f.host.engine.snapshots().find((x) => x.ruleId === RULE_ID)!;
      (f.host as any).handle(f.host.engine.ack(snap.key, f.now.t + 500));
      const tAck = f.now.t + 500;
      await step(f, 'm1', 'v_an', 90); // drop-out
      const tDrop = f.now.t;
      // one job for the alarm, however many changes happened
      const alarmId = (f.host as any).meta.get(snap.key).id as string;
      const jobs = (f.host as any).queue.filter((j: { alarmId?: string }) => j.alarmId === alarmId);
      expect(jobs).toHaveLength(1);
      expect(jobs[0].steps.map((x: { kind: string }) => x.kind)).toEqual(
        expect.arrayContaining(['pickup', 'ack', 'dropout']),
      );
      expect(f.host.coalescedWrites()).toBeGreaterThanOrEqual(2);
      expect(f.instances['pickup']).not.toHaveBeenCalled();
      f.log.length = 0;
      release();
      await f.host.flush();
      const writes = f.log.filter((l) => /^write:(pickup|ack|dropout)$/.test(l));
      expect(writes).toEqual(['write:pickup', 'write:ack', 'write:dropout']);
      expect((f.instances['pickup']!.mock.calls[0]![0] as { at: Date }).at.getTime()).toBe(tPick);
      expect((f.instances['ack']!.mock.calls[0]![1] as { at: Date }).at.getTime()).toBe(tAck);
      expect(f.instances['dropout']!.mock.calls[0]![1].getTime()).toBe(tDrop);
      // the latest extreme is stored once, not once per change
      expect(f.instances['recordExtreme']!.mock.calls.length).toBeLessThanOrEqual(1);
      expect(f.host.queued()).toBe(0);
    });

    it('a change that arrives while the alarm job runs opens a new job behind it (order kept)', async () => {
      const f = await make();
      await step(f, 'm1', 'v_an', 150);
      await f.host.flush();
      let release!: () => void;
      f.instances['pickup']!.mockClear();
      f.instances['dropout']!.mockImplementationOnce(
        () => new Promise<null>((r) => (release = () => r(null))),
      );
      const jobsOf = () =>
        (f.host as any).queue.filter((j: { alarmId?: string }) => j.alarmId !== undefined).length;
      await step(f, 'm1', 'v_an', 90); // drop-out starts and hangs
      await new Promise((r) => setImmediate(r));
      expect(jobsOf()).toBe(1);
      await step(f, 'm1', 'v_an', 150); // the next episode: a new alarm, a new job
      expect(jobsOf()).toBe(2);
      release();
      await f.host.flush();
      expect(f.instances['pickup']).toHaveBeenCalledTimes(1);
      expect(f.host.queued()).toBe(0);
    });

    it('at the absolute ceiling a pick-up evicts the oldest closed-episode job (counted); with none left it is refused', async () => {
      const f = await make();
      small(f);
      const release = await gate(f);
      const h = f.host as any;
      const ran: string[] = [];
      const closed = 10;
      const n = CAP - 1; // plus the gate job = at the ceiling
      for (let i = 0; i < n; i++) {
        const id = `alarm-${i}`;
        h.enqueueState(id, 'pickup', `pickup ${id}`, async () => void ran.push(id), {
          creates: id,
        });
        if (i < closed)
          h.enqueueState(id, 'dropout', `dropout ${id}`, async () => void ran.push(`${id}-end`));
      }
      expect(f.host.queued()).toBe(CAP);
      expect(f.host.droppedWrites()).toBe(0);
      // the next 15 pick-ups: ten evict the closed episodes, five are refused
      for (let i = 0; i < 15; i++) {
        const id = `late-${i}`;
        h.enqueueState(id, 'pickup', `pickup ${id}`, async () => void ran.push(id), {
          creates: id,
        });
      }
      expect(f.host.queued()).toBe(CAP);
      expect(f.host.droppedWrites()).toBe(15);
      // an incident open is held to the same ceiling
      (f.host as any).enqueue('incident open x', async () => void ran.push('incident'));
      expect(f.host.queued()).toBe(CAP);
      expect(f.host.droppedWrites()).toBe(16);
      release();
      await f.host.flush(60_000);
      expect(f.host.queued()).toBe(0);
      expect(ran).not.toContain('alarm-0');
      expect(ran).toContain(`alarm-${closed}`);
      expect(ran).toContain('late-0');
      expect(ran).not.toContain('late-14');
      expect(ran).not.toContain('incident');
      expect(f.host.writeStats()).toMatchObject({ queued: 0, dropped: 16, deadLetters: 0 });
    }, 60_000);

    it('an evicted pick-up releases the waiters of its row', async () => {
      const f = await make();
      small(f);
      const release = await gate(f);
      const h = f.host as any;
      for (let i = 0; i < CAP - 1; i++) {
        const id = `alarm-${i}`;
        h.enqueueState(id, 'pickup', `p${i}`, async () => undefined, { creates: id });
        if (i === 0) h.enqueueState(id, 'dropout', 'd0', async () => undefined);
      }
      let settledFirst = false;
      void f.host.settle(['alarm-0'], 60_000).then(() => (settledFirst = true));
      h.enqueueState('late', 'pickup', 'late', async () => undefined, { creates: 'late' });
      await new Promise((r) => setImmediate(r));
      expect(settledFirst).toBe(true);
      release();
      await f.host.flush(60_000);
    }, 60_000);

    it('ack is never dropped, suppress toggles collapse to the net state, shelve toggles stay (audit rows), nothing is trimmed by age', async () => {
      const f = await make();
      const release = await gate(f);
      const h = f.host as any;
      const ran: string[] = [];
      const add = (kind: string, tag = kind) =>
        h.enqueueState('a', kind, tag, async () => void ran.push(tag));
      h.enqueueState('a', 'pickup', 'pickup', async () => void ran.push('pickup'), {
        creates: 'a',
      });
      for (let i = 0; i < 40; i++) add('ack', `ack${i}`);
      for (let i = 0; i < 30; i++) {
        add('shelve', `shelve${i}`);
        add('unshelve', `unshelve${i}`);
        add('suppress', `suppress${i}`);
        add('unsuppress', `unsuppress${i}`);
      }
      add('shelve', 'shelve-last');
      add('dropout');
      expect(f.host.droppedWrites()).toBe(0);
      release();
      await f.host.flush();
      expect(ran.filter((x) => x.startsWith('ack'))).toHaveLength(40);
      expect(ran.filter((x) => /shelve/.test(x))).toHaveLength(61);
      expect(ran.filter((x) => /^(shelve|unshelve)/.test(x)).slice(0, 2)).toEqual([
        'shelve0',
        'unshelve0',
      ]);
      expect(ran.filter((x) => /suppress/.test(x))).toEqual(['unsuppress29']);
      expect(ran[0]).toBe('pickup');
      expect(ran[ran.length - 1]).toBe('dropout');
    });

    it('a replaceable step is replaced by the newer one and lands behind an ack that came in between', async () => {
      const f = await make();
      const release = await gate(f);
      const h = f.host as any;
      const ran: string[] = [];
      const add = (kind: string, tag: string) =>
        h.enqueueState('a', kind, tag, async () => void ran.push(tag));
      h.enqueueState('a', 'pickup', 'pickup', async () => void ran.push('pickup'), {
        creates: 'a',
      });
      add('refresh', 'refresh1');
      add('chattering', 'chat1');
      add('ack', 'ack');
      add('refresh', 'refresh2');
      add('extreme_silent', 'silent1');
      add('extreme_silent', 'silent2');
      add('chattering', 'chat2');
      release();
      await f.host.flush();
      expect(ran).toEqual(['pickup', 'ack', 'refresh2', 'silent2', 'chat2']);
    });

    it('extreme steps are not replaced: every one keeps its history row', async () => {
      const f = await make();
      const release = await gate(f);
      const h = f.host as any;
      const ran: string[] = [];
      h.enqueueState('a', 'pickup', 'pickup', async () => void ran.push('pickup'), {
        creates: 'a',
      });
      for (const v of ['x1', 'x2', 'x3'])
        h.enqueueState('a', 'extreme', v, async () => void ran.push(v));
      release();
      await f.host.flush();
      expect(ran).toEqual(['pickup', 'x1', 'x2', 'x3']);
    });

    it('a job with a drop-out only (its pick-up already stored) is never evicted, a whole closed episode is', async () => {
      const f = await make();
      small(f);
      const release = await gate(f);
      const h = f.host as any;
      const ran: string[] = [];
      // first in the queue: a drop-out only job, then whole closed episodes
      h.enqueueState('only-end', 'dropout', 'only-end', async () => void ran.push('only-end'));
      for (let i = 0; i < CAP - 2; i++) {
        const id = `c${i}`;
        h.enqueueState(id, 'pickup', id, async () => void ran.push(id), { creates: id });
        if (i === 0)
          h.enqueueState(id, 'dropout', `${id}-end`, async () => void ran.push(`${id}-end`));
      }
      expect(f.host.queued()).toBe(CAP);
      h.enqueueState('late', 'pickup', 'late', async () => void ran.push('late'), {
        creates: 'late',
      });
      expect(f.host.droppedWrites()).toBe(1);
      release();
      await f.host.flush(60_000);
      expect(ran).toContain('only-end');
      expect(ran).not.toContain('c0');
      expect(ran).toContain('late');
    }, 60_000);

    it('new peaks inside the deadband are a silent update, a clearly higher one is a history row', async () => {
      const f = await make();
      const release = await gate(f);
      await step(f, 'm1', 'v_an', 150); // pick-up
      f.instances['recordExtreme']!.mockClear();
      for (const v of [151, 152, 153, 160, 161, 175]) await step(f, 'm1', 'v_an', v, 6000);
      const calls = () => f.instances['recordExtreme']!.mock.calls;
      release();
      await f.host.flush();
      const rows = calls().filter(
        (c) => (c[2] as { transition?: boolean } | undefined)?.transition !== false,
      );
      const silent = calls().filter(
        (c) => (c[2] as { transition?: boolean } | undefined)?.transition === false,
      );
      expect(rows.length).toBeGreaterThanOrEqual(2);
      expect(silent.length).toBeGreaterThanOrEqual(1);
      expect(f.host.writeStats().extremesMerged).toBeGreaterThanOrEqual(1);
      // the last value stored is the true final peak
      const lastCall = calls()[calls().length - 1]!;
      expect((lastCall[1] as { value: number }).value).toBe(175);
    });

    it('past MAX_EXTREME_HISTORY history steps the last waiting one is overwritten with the newest peak', async () => {
      const f = await make();
      small(f);
      const release = await gate(f);
      const h = f.host as any;
      const ran: string[] = [];
      h.enqueueState('a', 'pickup', 'pickup', async () => void ran.push('pickup'), {
        creates: 'a',
      });
      for (let i = 1; i <= 40; i++)
        h.enqueueState('a', 'extreme', `x${i}`, async () => void ran.push(`x${i}`));
      expect(f.host.writeStats().extremesMerged).toBe(40 - XMAX);
      release();
      await f.host.flush();
      const xs = ran.filter((x) => x.startsWith('x'));
      expect(xs).toHaveLength(XMAX);
      expect(xs[xs.length - 1]).toBe('x40'); // the final peak, in place of the last one
      expect(xs[0]).toBe('x1');
    });

    it('the total step budget bounds the queue: over it a step is refused unless a closed episode can be evicted', async () => {
      const f = await make();
      small(f);
      const release = await gate(f);
      const h = f.host as any;
      h.stepsQueued = STEPCAP; // as if the queue held that many steps
      h.enqueueState('refused', 'pickup', 'pickup', async () => undefined, { creates: 'refused' });
      expect(f.host.droppedWrites()).toBe(1);
      h.stepsQueued = 0;
      h.enqueueState('a', 'pickup', 'pickup', async () => undefined, { creates: 'a' });
      h.stepsQueued = STEPCAP;
      h.enqueueState('a', 'extreme', 'x', async () => undefined); // a net new step: refused
      expect(f.host.droppedWrites()).toBe(2);
      // a replacement adds nothing: it is not held to the ceiling
      h.enqueueState('a', 'refresh', 'r1', async () => undefined); // refused (new)
      expect(f.host.droppedWrites()).toBe(3);
      h.stepsQueued = 0;
      h.enqueueState('a', 'refresh', 'r1', async () => undefined);
      h.stepsQueued = STEPCAP;
      h.enqueueState('a', 'refresh', 'r2', async () => undefined); // replaces r1
      expect(f.host.droppedWrites()).toBe(3);
      h.enqueueState('a', 'ack', 'ack', async () => undefined); // an ack joins past the ceiling too
      expect(f.host.droppedWrites()).toBe(3);
      h.enqueueState('a', 'dropout', 'dropout', async () => undefined); // a drop-out may still join
      expect(h.alarmJobs.get('a').steps.map((x: { label: string }) => x.label)).toEqual([
        'pickup',
        'r2',
        'ack',
        'dropout',
      ]);
      h.stepsQueued = 4;
      release();
      await f.host.flush();
      expect(h.stepsQueued).toBe(0);
    });

    it('at the extreme limit a newer peak goes behind a silent update, so the stored peak never rolls back', async () => {
      const f = await make();
      small(f);
      const release = await gate(f);
      const h = f.host as any;
      const stored: number[] = [];
      const ex = (kind: string, v: number) =>
        h.enqueueState('a', kind, `x${v}`, async () => void stored.push(v));
      h.enqueueState('a', 'pickup', 'pickup', async () => undefined, { creates: 'a' });
      for (let v = 1; v <= XMAX; v++) ex('extreme', v);
      ex('extreme_silent', 17); // inside the deadband
      ex('extreme', 30); // a clearly higher peak, the limit is reached
      release();
      await f.host.flush();
      expect(stored[stored.length - 1]).toBe(30);
      expect(Math.max(...stored)).toBe(30);
      expect(stored).not.toContain(XMAX); // the last history step made room for it
    });

    it('a drop-out and an ack are never refused, even when they open a job past the ceiling', async () => {
      const f = await make();
      small(f);
      const release = await gate(f);
      const h = f.host as any;
      const ran: string[] = [];
      for (let i = 0; i < CAP - 1; i++) {
        const id = `p${i}`;
        h.enqueueState(id, 'pickup', id, async () => undefined, { creates: id });
      }
      expect(f.host.queued()).toBe(CAP);
      h.enqueueState('old1', 'dropout', 'dropout old1', async () => void ran.push('dropout old1'));
      h.enqueueState('old2', 'ack', 'ack old2', async () => void ran.push('ack old2'));
      h.enqueueState('p0', 'dropout', 'dropout p0', async () => void ran.push('dropout p0')); // joins
      expect(f.host.droppedWrites()).toBe(0);
      expect(f.host.queued()).toBe(CAP + 2);
      release();
      await f.host.flush(60_000);
      expect(ran.sort()).toEqual(['ack old2', 'dropout old1', 'dropout p0']);
    }, 60_000);

    it('after a refused pick-up the later drop-out and ack of that episode are dropped, not queued', async () => {
      const f = await make();
      small(f);
      const release = await gate(f);
      const h = f.host as any;
      for (let i = 0; i < CAP - 1; i++) {
        const id = `p${i}`;
        h.enqueueState(id, 'pickup', id, async () => undefined, { creates: id });
      }
      expect(f.host.queued()).toBe(CAP);
      h.enqueueState('gone', 'pickup', 'gone', async () => undefined, { creates: 'gone' });
      expect(f.host.droppedWrites()).toBe(1);
      h.enqueueState('gone', 'ack', 'ack gone', async () => undefined);
      h.enqueueState('gone', 'dropout', 'dropout gone', async () => undefined);
      expect(f.host.queued()).toBe(CAP);
      expect(f.host.droppedWrites()).toBe(3);
      expect(h.stepsQueued).toBe(CAP - 1);
      expect(h.unstored.has('gone')).toBe(true); // cleared only with its meta (newMeta, dropMeta)
      release();
      await f.host.flush(60_000);
    }, 60_000);

    it('an evicted episode drops its later steps too', async () => {
      const f = await make();
      small(f);
      const release = await gate(f);
      const h = f.host as any;
      h.enqueueState('e0', 'pickup', 'e0', async () => undefined, { creates: 'e0' });
      h.enqueueState('e0', 'dropout', 'e0-end', async () => undefined);
      for (let i = 1; i < CAP - 1; i++) {
        const id = `e${i}`;
        h.enqueueState(id, 'pickup', id, async () => undefined, { creates: id });
      }
      h.enqueueState('late', 'pickup', 'late', async () => undefined, { creates: 'late' });
      expect(f.host.droppedWrites()).toBe(1); // e0 evicted
      h.enqueueState('e0', 'ack', 'ack e0', async () => undefined);
      expect(f.host.droppedWrites()).toBe(2);
      expect(f.host.queued()).toBe(CAP);
      release();
      await f.host.flush(60_000);
    }, 60_000);

    it('the mark of an evicted episode is cleared when a new episode of the same key replaces the meta', async () => {
      const f = await make();
      small(f);
      const h = f.host as any;
      await step(f, 'm1', 'v_an', 150); // pick-up of episode 1
      const snap = f.host.engine.snapshots().find((x) => x.ruleId === RULE_ID)!;
      const oldId = h.meta.get(snap.key).id as string;
      h.unstored.add(oldId); // as after an eviction
      await step(f, 'm1', 'v_an', 90); // drop-out
      await step(f, 'm1', 'v_an', 150); // episode 2 of the same key: new meta
      const newId = h.meta.get(snap.key).id as string;
      expect(newId).not.toBe(oldId);
      expect(h.unstored.has(oldId)).toBe(false);
      // and the new pick-up does not try to supersede a row that was never stored
      await f.host.flush();
      expect(f.instances['ack']).not.toHaveBeenCalledWith(oldId, expect.anything(), null);
    });

    describe('a changed alarm text is re-stored through the queue as a refresh step', () => {
      const renamed = async (f: Fixture) => {
        const h = f.host as any;
        const snap = f.host.engine.snapshots().find((x) => x.ruleId === RULE_ID)!;
        h.onUpsert(
          { kind: 'upsert', instance: { ...snap, ruleName: 'Renamed' }, transition: null },
          false,
        );
        return { h, snap, id: h.meta.get(snap.key).id as string };
      };

      it('joins the waiting job of the alarm', async () => {
        const f = await make();
        const release = await gate(f);
        await step(f, 'm1', 'v_an', 150); // pick-up waits behind the gate
        const queued = f.host.queued();
        const { h, id } = await renamed(f);
        expect(f.host.queued()).toBe(queued);
        expect(h.alarmJobs.get(id).steps.map((x: { kind: string }) => x.kind)).toEqual([
          'pickup',
          'refresh',
        ]);
        f.instances['pickup']!.mockClear();
        release();
        await f.host.flush();
        const names = f.instances['pickup']!.mock.calls.map(
          (c) => (c[0] as { detail: { ruleName: string } }).detail.ruleName,
        );
        expect(names[names.length - 1]).toBe('Renamed');
      });

      it('opens a new job when none waits', async () => {
        const f = await make();
        await step(f, 'm1', 'v_an', 150);
        await f.host.flush();
        const release = await gate(f);
        const before = f.host.queued();
        const { h, id } = await renamed(f);
        expect(f.host.queued()).toBe(before + 1);
        expect(h.alarmJobs.get(id).steps.map((x: { kind: string }) => x.kind)).toEqual(['refresh']);
        release();
        await f.host.flush();
      });

      it('is dropped (counted) for an alarm id whose row was never stored', async () => {
        const f = await make();
        await step(f, 'm1', 'v_an', 150);
        await f.host.flush();
        const release = await gate(f);
        const snap = f.host.engine.snapshots().find((x) => x.ruleId === RULE_ID)!;
        const h = f.host as any;
        h.unstored.add(h.meta.get(snap.key).id);
        const before = f.host.queued();
        const dropped = f.host.droppedWrites();
        await renamed(f);
        expect(f.host.queued()).toBe(before);
        expect(f.host.droppedWrites()).toBe(dropped + 1);
        release();
        await f.host.flush();
      });

      it('respects the ceiling: refused when the queue is full and nothing can be evicted', async () => {
        const f = await make();
        await step(f, 'm1', 'v_an', 150);
        await f.host.flush();
        const release = await gate(f);
        small(f);
        const h = f.host as any;
        for (let i = 0; i < CAP - 1; i++) {
          const id = `p${i}`;
          h.enqueueState(id, 'pickup', id, async () => undefined, { creates: id });
        }
        expect(f.host.queued()).toBe(CAP);
        const dropped = f.host.droppedWrites();
        await renamed(f);
        expect(f.host.queued()).toBe(CAP);
        expect(f.host.droppedWrites()).toBe(dropped + 1);
        release();
        await f.host.flush();
      });
    });

    it('a whole closed episode is evictable whatever its last step is', async () => {
      const f = await make();
      small(f);
      const release = await gate(f);
      const h = f.host as any;
      const ran: string[] = [];
      h.enqueueState('e0', 'pickup', 'e0', async () => void ran.push('e0'), { creates: 'e0' });
      h.enqueueState('e0', 'dropout', 'e0-end', async () => void ran.push('e0-end'));
      h.enqueueState('e0', 'chattering', 'e0-chat', async () => void ran.push('e0-chat'));
      for (let i = 1; i < CAP - 1; i++) {
        const id = `e${i}`;
        h.enqueueState(id, 'pickup', id, async () => void ran.push(id), { creates: id });
      }
      h.enqueueState('late', 'pickup', 'late', async () => void ran.push('late'), {
        creates: 'late',
      });
      expect(f.host.droppedWrites()).toBe(1);
      release();
      await f.host.flush(60_000);
      expect(ran).not.toContain('e0');
      expect(ran).toContain('late');
    }, 60_000);

    it('a transient failure in the middle of a job resumes at that step, earlier steps do not run again', async () => {
      const f = await make();
      const release = await gate(f);
      const h = f.host as any;
      const ran: string[] = [];
      let fails = 2;
      h.enqueueState('a', 'pickup', 'pickup', async () => void ran.push('pickup'), {
        creates: 'a',
      });
      h.enqueueState('a', 'ack', 'ack', async () => {
        ran.push('ack-try');
        if (fails-- > 0) throw new Error('deadlock');
      });
      h.enqueueState('a', 'dropout', 'dropout', async () => void ran.push('dropout'));
      release();
      await f.host.flush();
      expect(ran).toEqual(['pickup', 'ack-try', 'ack-try', 'ack-try', 'dropout']);
      expect(f.host.deadLettered()).toBe(0);
    });

    it('the pick-up releases the waiters of its row as soon as it is stored, not at the end of the job', async () => {
      const f = await make();
      const release = await gate(f);
      const h = f.host as any;
      let openAck!: () => void;
      h.enqueueState('a', 'pickup', 'pickup', async () => undefined, { creates: 'a' });
      h.enqueueState('a', 'ack', 'ack', () => new Promise<void>((r) => (openAck = r)));
      let settled = false;
      void f.host.settle(['a'], 60_000).then(() => (settled = true));
      release();
      await new Promise((r) => setTimeout(r, 20)); // the pick-up is stored, the ack hangs
      expect(settled).toBe(true);
      openAck();
      await f.host.flush();
    });

    it('a dead-lettered pick-up also releases its waiters', async () => {
      const f = await make();
      const release = await gate(f);
      const h = f.host as any;
      h.enqueueState(
        'a',
        'pickup',
        'pickup',
        async () => {
          throw Object.assign(new Error('bad'), { code: '22P02' });
        },
        { creates: 'a' },
      );
      h.enqueueState('a', 'ack', 'ack', () => new Promise<void>(() => undefined));
      let settled = false;
      void f.host.settle(['a'], 60_000).then(() => (settled = true));
      release();
      await new Promise((r) => setTimeout(r, 20));
      expect(settled).toBe(true);
    });

    it('incident writes interleave with coalesced alarm steps in queue order', async () => {
      const f = await make();
      const release = await gate(f);
      const h = f.host as any;
      const ran: string[] = [];
      h.enqueueState('a', 'pickup', 'pickup', async () => void ran.push('pickup'), {
        creates: 'a',
      });
      h.enqueue('incident open', async () => void ran.push('incident open'));
      h.enqueueState('a', 'ack', 'ack', async () => void ran.push('ack')); // joins the waiting job, ahead of the incident
      h.enqueueState('b', 'pickup', 'pickup b', async () => void ran.push('pickup b'), {
        creates: 'b',
      });
      h.enqueue('incident close', async () => void ran.push('incident close'));
      h.enqueueState('b', 'dropout', 'dropout b', async () => void ran.push('dropout b'));
      expect(f.host.queued()).toBe(1 + 4); // gate, job a, incident open, job b, incident close
      release();
      await f.host.flush();
      expect(ran).toEqual([
        'pickup',
        'ack',
        'incident open',
        'pickup b',
        'dropout b',
        'incident close',
      ]);
    });

    it('a setRules reload while a job waits keeps the job and its pending create', async () => {
      const f = await make();
      const release = await gate(f);
      const h = f.host as any;
      const ran: string[] = [];
      h.enqueueState('a', 'pickup', 'pickup', async () => void ran.push('pickup'), {
        creates: 'a',
      });
      h.enqueueState('a', 'ack', 'ack', async () => void ran.push('ack'));
      f.saved();
      await f.host.requestRebuild();
      expect(f.host.queued()).toBe(2);
      let settled = false;
      void f.host.settle(['a'], 60_000).then(() => (settled = true));
      release();
      await f.host.flush();
      expect(ran).toEqual(['pickup', 'ack']);
      expect(settled).toBe(true);
    });

    it('a failing step is dead-lettered alone, the later steps of the alarm still run', async () => {
      const f = await make();
      const release = await gate(f);
      const h = f.host as any;
      const ran: string[] = [];
      h.enqueueState('a', 'pickup', 'pickup', async () => void ran.push('pickup'), {
        creates: 'a',
      });
      h.enqueueState('a', 'ack', 'ack', async () => {
        throw Object.assign(new Error('bad'), { code: '22P02' });
      });
      h.enqueueState('a', 'dropout', 'dropout', async () => void ran.push('dropout'));
      release();
      await f.host.flush();
      expect(ran).toEqual(['pickup', 'dropout']);
      expect(f.host.deadLettered()).toBe(1);
    });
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
    // the start-up reconcile (F-12a) replays its own kinds; only the poll asks for counter_reset
    const polls = eventsSince.mock.calls.filter((c) =>
      (c as unknown as string[][])[2]!.includes('counter_reset'),
    );
    expect(polls[0]![0]).toBe(new Date(T0).toISOString());
    expect(polls[0]![1]).toBe('00000000-0000-0000-0000-000000000000');
    expect(polls[1]![0]).toBe(new Date(T0 + 5000).toISOString());
    expect(polls[1]![1]).toBe('44444444-4444-4444-8444-444444444444');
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

describe('the converted W5 demand rule in the engine host (B2.6w)', () => {
  const W5_ID = '55555555-5555-4555-8555-555555555555';
  const TARGET_ID = '66666666-6666-4666-8666-666666666667';
  const tree = [
    {
      id: 'site',
      parentId: null,
      kind: 'site',
      name: 'site',
      deviceId: null,
      isTotal: false,
      sortOrder: 0,
      path: '/site/',
      depth: 0,
    },
    {
      id: 'inc',
      parentId: 'site',
      kind: 'meter',
      name: 'inc',
      deviceId: 'm1',
      isTotal: true,
      sortOrder: 0,
      path: '/site/inc/',
      depth: 1,
    },
  ];
  const w5Base = {
    id: W5_ID,
    siteId: 's1',
    name: '',
    kind: 'demand_mdi' as const,
    category: 'energy' as const,
    enabled: true,
    priority: 'medium' as const,
    scopeNodeId: null,
    params: { pct: 85 } as Record<string, number | null>,
    raiseDelayS: 5,
    clearDelayS: 30,
  };
  const w5Rec = {
    ...w5Base,
    doc: synthesizeLegacyDoc(w5Base),
    legacy: true,
    isSystemOverride: false,
    revision: 1,
    createdBy: null,
    createdAt: new Date(T0),
    updatedAt: new Date(T0),
    deletedAt: null,
  };
  /** The record the converter leaves behind (the plan, applied as the repository does). */
  const converted = () => {
    const p = planW5Demand({ siteId: 's1', w5: w5Rec as never, docRules: [] });
    if (!p.ok || p.action !== 'converted') throw new Error('not converted');
    expect(AlarmRuleDocSchema.safeParse(p.doc).success).toBe(true);
    return { ...w5Rec, name: p.name, enabled: p.enabled, legacy: false, doc: p.doc, revision: 2 };
  };
  const activeW5Row = {
    id: '77777777-7777-4777-8777-777777777778',
    siteId: 's1',
    ruleId: W5_ID,
    ruleRevision: 1,
    kind: 'demand_mdi',
    level: 'hi',
    category: 'energy',
    deviceId: 'm1',
    tagKey: 'p_dmd_present',
    priority: 'medium',
    state: 'active',
    ackState: 'active_unacked',
    startedAt: new Date(T0 - 60_000),
    lastPickupAt: new Date(T0 - 60_000),
    lastPickupKey: new Date(T0 - 60_000).toISOString(),
    clearedAt: null,
    lastValue: 88,
    setpoint: 85,
    unit: '%',
    direction: 'high',
    detail: {},
    extremeValue: 88,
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
    revision: 3,
  };

  it('loads the converted rule without an invalid-document warning and raises one alarm at 86 % after delayOnS', async () => {
    const rec = converted();
    const f = await make({
      rules: [rec],
      devices: ['m1'],
      nodes: tree,
      contractMdiKw: 1000,
      noWait: true,
    });
    const warn = jest.spyOn((f.host as any).log, 'warn').mockImplementation(() => undefined);
    await f.host.ready;
    expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).not.toMatch(/invalid document/);
    expect((f.host as any).engineRules.get(W5_ID)).toMatchObject({
      type: 'demand_mdi',
      warnPct: 85,
      delayOnS: 5,
      delayOffS: 30,
      enabled: true,
    });
    // 860 kW of a 1000 kW contract MDI is 86 %, above the 85 % setpoint: nothing before the 5 s delay
    for (let i = 0; i < 4; i++) await step(f, 'm1', 'p_dmd_present', 860);
    expect(alarmFrames(f, 'demand_mdi')).toHaveLength(0);
    for (let i = 0; i < 4; i++) await step(f, 'm1', 'p_dmd_present', 860);
    const frames = alarmFrames(f, 'demand_mdi');
    expect(frames.map((x) => x.transition)).toEqual(['pickup']);
    expect(frames[0]!.alarm).toMatchObject({
      ruleId: W5_ID,
      kind: 'demand_mdi',
      level: 'hi',
      priority: 'medium',
      deviceId: 'm1',
    });
    await f.host.flush();
    expect(
      f.instances['pickup']!.mock.calls.filter(
        (c) => (c[0] as { ruleId: string }).ruleId === W5_ID,
      ),
    ).toHaveLength(1);
  });

  it('converted case: an active W5 alarm carries on (same rule id): no drop-out, no new pick-up, no frame', async () => {
    const f = await make({
      rules: [converted()],
      devices: ['m1'],
      nodes: tree,
      contractMdiKw: 1000,
      activeRows: [activeW5Row],
    });
    expect(f.host.liveOf(activeW5Row.id)).toBeDefined();
    expect(f.instances['dropout']).not.toHaveBeenCalled();
    const before = f.published.length;
    // a rule edit and two more cycles change nothing
    f.saved();
    await f.host.requestRebuild();
    await step(f, 'm1', 'p_dmd_present', 880);
    await step(f, 'm1', 'p_dmd_present', 880);
    await f.host.flush();
    expect(f.instances['dropout']).not.toHaveBeenCalled();
    expect(alarmFrames(f, 'demand_mdi').filter((x) => x.transition !== 'extreme')).toHaveLength(0);
    expect(f.published.length).toBeGreaterThanOrEqual(before);
    expect(f.host.liveOf(activeW5Row.id)).toBeDefined();
  });

  it('merged case: the W5 alarm drops out once with "rule removed" (not a recovery), the document rule raises its own', async () => {
    const target = {
      ...w5Rec,
      id: TARGET_ID,
      legacy: false,
      name: 'Site demand',
      doc: {
        schemaVersion: 1,
        id: TARGET_ID,
        siteId: 's1',
        type: 'demand_mdi',
        name: 'Site demand',
        enabled: true,
        category: 'energy',
        priority: 'high',
        scope: { kind: 'all' },
        delayOnS: 0,
        delayOffS: 0,
        warnPct: 85,
      },
      revision: 5,
    };
    const f = await make({
      rules: [target],
      devices: ['m1'],
      nodes: tree,
      contractMdiKw: 1000,
      activeRows: [activeW5Row],
    });
    expect(f.instances['dropout']).toHaveBeenCalledTimes(1);
    const call = f.instances['dropout']!.mock.calls[0]!;
    expect(call[0]).toBe(activeW5Row.id);
    expect(call[3]).toBe('rule_removed');
    expect(f.host.liveOf(activeW5Row.id)).toBeUndefined();
    // at most one active demand alarm per site afterwards
    await step(f, 'm1', 'p_dmd_present', 880);
    await step(f, 'm1', 'p_dmd_present', 880);
    const active = f.host.engine
      .snapshots()
      .filter((x) => x.ruleType === 'demand_mdi' && x.state.startsWith('active'));
    expect(active).toHaveLength(1);
    expect(active[0]!.ruleId).toBe(TARGET_ID);
  });
});

describe('AlarmEngineService catch-up after a stop (D-3)', () => {
  const M = 60_000;
  const OPEN_ID = '22222222-2222-4222-8222-222222222222';
  /** One minute of `v_an` on `m1` per entry of `byMinute` (key = minutes before the start, 10 = oldest). */
  const history =
    (byMinute: Record<number, number | null>, deviceId = 'm1') =>
    (from: number, to: number): BucketRow[] =>
      Object.entries(byMinute)
        .map(([ago, avg]) => ({
          bucketMs: T0 - Number(ago) * M,
          deviceId,
          tagKey: 'v_an',
          avg,
          quality: 0,
        }))
        .filter((r) => r.bucketMs >= from && r.bucketMs < to);
  const openRow = (over: Record<string, unknown> = {}) => ({
    id: OPEN_ID,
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
    startedAt: new Date(T0 - 20 * M),
    lastPickupAt: new Date(T0 - 20 * M),
    lastPickupKey: new Date(T0 - 20 * M).toISOString(),
    clearedAt: null,
    lastValue: 130,
    setpoint: 100,
    unit: 'V',
    direction: 'high',
    detail: {},
    extremeValue: 140,
    extremeAt: new Date(T0 - 20 * M),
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
  const ROC_ID = '44444444-4444-4444-8444-444444444444';
  const KEY = `${RULE_ID}|m1|hi`;
  const userPickups = (f: Fixture) =>
    f.instances['pickup']!.mock.calls.map((c) => c[0]).filter((i) => i.ruleId === RULE_ID);

  it('does nothing without a stored sign of life (first start or upgrade)', async () => {
    const f = await make({ history: history({ 5: 150, 4: 150 }) });
    expect(f.host.lastCatchUp).toBeUndefined();
    await f.host.flush();
    expect(userPickups(f)).toHaveLength(0);
  });

  it('raises a breach of the gap at its real start time, marks it, notifies once, and does not pick it up again', async () => {
    const notified: [string, string][] = [];
    // stopped 10 minutes ago; the value was over the setpoint from 4 minutes ago and still is
    const f = await make({
      heartbeat: T0 - 10 * M,
      history: history({ 6: 90, 5: 90, 4: 150, 3: 160, 2: 155, 1: 150 }),
      notified,
    });
    expect(f.host.lastCatchUp).toMatchObject({ rules: 1, raised: 1, cleared: 0 });
    await f.host.flush();
    const pickups = userPickups(f);
    expect(pickups).toHaveLength(1);
    expect(pickups[0]!.at).toEqual(new Date(T0 - 4 * M));
    expect(pickups[0]!.detail).toMatchObject({
      ruleName: 'High volts',
      foundOnCatchUp: true,
      catchUpWindow: {
        from: new Date(T0 - 10 * M).toISOString(),
        to: new Date(T0).toISOString(),
      },
    });
    expect(f.host.engine.snapshot(KEY)?.extremeValue).toBe(160);
    expect(notified).toEqual([['high', pickups[0]!.id]]);
    // the live engine continues the same occurrence: a live reading above the setpoint is not a second pick-up
    await step(f, 'm1', 'v_an', 170);
    await step(f, 'm1', 'v_an', 170);
    await f.host.flush();
    expect(userPickups(f)).toHaveLength(1);
    expect(notified).toHaveLength(1);
    expect(f.host.engine.snapshot(KEY)).toMatchObject({
      state: 'active_unacked',
      occurrences: 1,
    });
    // and a later live pick-up is an ordinary one: no mark
    await step(f, 'm1', 'v_an', 80);
    await step(f, 'm1', 'v_an', 160);
    await f.host.flush();
    const later = userPickups(f);
    expect(later).toHaveLength(2);
    expect(later[1]!.detail).not.toHaveProperty('foundOnCatchUp');
  });

  it('a breach that ended during the gap is stored raised and cleared, with both real times, and not announced', async () => {
    const notified: [string, string][] = [];
    const f = await make({
      heartbeat: T0 - 10 * M,
      history: history({ 8: 90, 7: 150, 6: 152, 5: 90, 4: 90, 3: 90 }),
      notified,
    });
    expect(f.host.lastCatchUp).toMatchObject({ raised: 1, cleared: 1 });
    await f.host.flush();
    const [p] = userPickups(f);
    expect(p!.at).toEqual(new Date(T0 - 7 * M));
    const drop = f.instances['dropout']!.mock.calls.find((c) => c[0] === p!.id)!;
    expect(drop[1]).toEqual(new Date(T0 - 5 * M));
    expect(f.host.engine.snapshot(KEY)?.state).toBe('rtn_unacked');
    expect(notified).toEqual([]);
  });

  it('an alarm open before the stop is continued: no second row, no second notification', async () => {
    const notified: [string, string][] = [];
    const f = await make({
      heartbeat: T0 - 10 * M,
      history: history({ 9: 150, 8: 160, 7: 150, 3: 150 }),
      activeRows: [openRow()],
      notified,
    });
    await f.host.flush();
    expect(userPickups(f)).toHaveLength(0);
    expect(notified).toEqual([]);
    expect(f.host.liveOf(OPEN_ID)).toMatchObject({ occurrences: 1 });
    expect(f.host.engine.snapshot(KEY)).toMatchObject({
      state: 'active_unacked',
      startedAt: T0 - 20 * M,
    });
  });

  it('clears an alarm that was open before the stop when it came back during the gap', async () => {
    const f = await make({
      heartbeat: T0 - 10 * M,
      history: history({ 9: 150, 8: 90, 7: 90, 3: 90 }),
      activeRows: [openRow()],
    });
    await f.host.flush();
    const drop = f.instances['dropout']!.mock.calls.find((c) => c[0] === OPEN_ID)!;
    expect(drop[1]).toEqual(new Date(T0 - 8 * M));
    expect(userPickups(f)).toHaveLength(0);
    expect(f.host.engine.snapshot(KEY)?.state).toBe('rtn_unacked');
  });

  it('respects the cap: only the newest part of a long outage is replayed', async () => {
    const reads: [number, number][] = [];
    const f = await make({
      heartbeat: T0 - 3 * 24 * 60 * M,
      history: (from, to) => {
        reads.push([from, to]);
        return [];
      },
    });
    const w = f.host.lastCatchUp!.window;
    expect(w.toMs - w.fromMs).toBe(24 * 60 * M);
    expect(w.truncated).toBe(true);
    expect(Math.min(...reads.map((r) => r[0]))).toBe(T0 - 24 * 60 * M);
    expect(Math.max(...reads.map((r) => r[1]))).toBe(T0);
  });

  it('lists what it cannot replay and skips it', async () => {
    const f = await make({
      heartbeat: T0 - 10 * M,
      history: history({}),
      rules: [
        ruleRec(),
        {
          ...ruleRec({ id: ROC_ID, kind: 'rate_of_change', name: 'ROC' }),
          doc: {
            schemaVersion: 1,
            id: ROC_ID,
            type: 'rate_of_change',
            name: 'ROC',
            enabled: true,
            priority: 'high',
            scope: { kind: 'all' },
            delayOnS: 0,
            delayOffS: 0,
            tagKey: 'v_an',
            delta: 5,
            windowS: 60,
            direction: 'both',
          },
        },
      ],
    });
    expect(f.host.lastCatchUp!.skipped).toMatchObject({
      rate_of_change: 1,
      system: expect.any(Number),
    });
    expect(f.host.lastCatchUp!.rules).toBe(1);
  });

  it('a failed history read does not stop the engine from starting', async () => {
    const f = await make({
      heartbeat: T0 - 10 * M,
      history: () => {
        throw new Error('db down');
      },
      noWait: true,
    });
    f.host.catchUpRetryMs = 0;
    await f.host.ready;
    await step(f, 'm1', 'v_an', 150);
    expect(userFrames(f).map((x) => x.transition)).toEqual(['pickup']);
  });

  it('holds live readings while the replay runs, then applies them', async () => {
    const f = await make({
      heartbeat: T0 - 10 * M,
      history: history({ 5: 90 }),
    });
    expect(f.host.lastCatchUp).toBeDefined();
    await step(f, 'm1', 'v_an', 150);
    expect(userFrames(f).map((x) => x.transition)).toEqual(['pickup']);
    // an ordinary live pick-up: not marked
    await f.host.flush();
    expect(userPickups(f)[0]!.detail).not.toHaveProperty('foundOnCatchUp');
  });

  it('an acknowledge and a shelve during the replay survive the hand-off (review A, item 1)', async () => {
    // eslint-disable-next-line prefer-const -- assigned after `make` returns; the history callback reads it later
    let fx: Fixture | undefined;
    const f = await make({
      heartbeat: T0 - 10 * M,
      activeRows: [openRow()],
      noWait: true,
      history: (from, to) => {
        if (fx && from < to && !fx.host.engine.snapshot(KEY)?.shelvedUntil) {
          fx.host.applyAck(OPEN_ID, { by: 'Operator', actorId: null }, 'seen', T0);
          void fx.host.applyShelve(OPEN_ID, { by: 'Operator', actorId: null }, 30, 'noisy');
        }
        return history({ 9: 150, 3: 150 })(from, to);
      },
    });
    fx = f;
    await f.host.ready;
    await f.host.flush();
    expect(f.host.engine.snapshot(KEY)).toMatchObject({ state: 'active_acked' });
    expect(f.host.engine.snapshot(KEY)?.shelvedUntil).toBeGreaterThan(T0);
  });

  it('a history read that fails half way and is retried gives no duplicate row (review A, item 2)', async () => {
    let calls = 0;
    const f = await make({
      heartbeat: T0 - 3 * 60 * M,
      noWait: true,
      history: (from, to) => {
        calls += 1;
        // the second hour of the first attempt fails: the first hour has been read and replayed already
        if (calls === 2) throw new Error('db blip');
        return history({ 170: 150 })(from, to);
      },
    });
    f.host.catchUpRetryMs = 0;
    await f.host.ready;
    await f.host.flush();
    expect(calls).toBeGreaterThan(3);
    expect(userPickups(f)).toHaveLength(1);
    expect(userPickups(f)[0]!.at).toEqual(new Date(T0 - 170 * M));
  });

  const storedRow = (over: Record<string, unknown> = {}) => {
    const startedAt = (over['startedAt'] as Date | undefined) ?? new Date(T0 - 4 * M);
    return openRow({
      state: 'cleared',
      ackState: 'normal',
      startedAt,
      clearedAt: new Date(startedAt.getTime() + 30_000),
      detail: { foundOnCatchUp: true },
      ...over,
    });
  };

  it('a pick-up an earlier catch-up already stored (same start) is not stored again, nor its incident', async () => {
    const f = await make({
      heartbeat: T0 - 10 * M,
      history: history({ 6: 90, 5: 90, 4: 150, 3: 90, 2: 90 }),
      listRows: (filter) =>
        filter.startedFrom
          ? [storedRow({ incidentId: '0f0f0f0f-0000-4000-8000-000000000001' })]
          : [],
    });
    await f.host.flush();
    expect(userPickups(f)).toHaveLength(0);
    expect(f.host.lastCatchUp).toMatchObject({ raised: 0 });
    expect(f.incidents['create']).not.toHaveBeenCalled();
    expect(f.incidents['attach']).not.toHaveBeenCalled();
  });

  it('a stored row whose link to its incident was lost in a kill is linked on the repeat run, without a second row (H1)', async () => {
    const f = await make({
      heartbeat: T0 - 10 * M,
      history: history({ 6: 90, 5: 90, 4: 150, 3: 90, 2: 90 }),
      // the killed run stored the row (found on catch-up) and the incident opened, but the link never ran
      listRows: (filter) => (filter.startedFrom ? [storedRow({ id: OPEN_ID })] : []),
    });
    await f.host.flush();
    expect(userPickups(f)).toHaveLength(0);
    expect(f.incidents['attach']).toHaveBeenCalledWith(
      expect.any(String),
      OPEN_ID,
      expect.anything(),
    );
    // the incident is opened by a call that is a no-op when it exists; its id is the same on every run
    const incId = f.incidents['attach']!.mock.calls[0][0];
    const g = await make({
      heartbeat: T0 - 10 * M,
      history: history({ 6: 90, 5: 90, 4: 150, 3: 90, 2: 90 }),
      listRows: (filter) => (filter.startedFrom ? [storedRow({ id: OPEN_ID })] : []),
    });
    await g.host.flush();
    expect(g.incidents['attach']!.mock.calls[0][0]).toBe(incId);
  });

  it('an interrupted run with three members: all end up on one incident, ended when the replay says (review round 12)', async () => {
    const hist = (from: number, to: number): BucketRow[] =>
      ['m1', 'm2', 'm3'].flatMap((d) =>
        history({ 6: 90, 5: 90, 4: 150, 3: 150, 2: 90, 1: 90 }, d)(from, to),
      );
    const devices = ['m1', 'm2', 'm3'];
    const ids = {
      m1: '11111111-1111-4111-8111-111111111111',
      m2: '22222222-2222-4222-8222-222222222222',
    };
    // a clean run: what the incident is called and when it ends
    const a = await make({ heartbeat: T0 - 10 * M, devices, history: hist });
    await a.host.flush();
    const incId = a.incidents['create']!.mock.calls[0][0].id as string;
    const endOf = (f: typeof a) =>
      f.incidents['close']!.mock.calls.filter((c) => c[0] === incId).map((c) =>
        (c[1] as Date).getTime(),
      );
    expect(endOf(a).length).toBeGreaterThan(0);
    // the killed run: m1 stored and linked, m2 stored without its link, m3 not stored; the incident was left open
    // (the start-up defers closing an incident an interrupted catch-up opened)
    const row = (d: 'm1' | 'm2', over: Record<string, unknown> = {}) =>
      storedRow({
        id: ids[d],
        deviceId: d,
        startedAt: new Date(T0 - 4 * M),
        clearedAt: null,
        state: 'active',
        ackState: 'active_unacked',
        ...over,
      });
    const b = await make({
      heartbeat: T0 - 10 * M,
      devices,
      history: hist,
      openIncidents: [{ id: incId }],
      listRows: (filter) =>
        filter.startedFrom ? [row('m1', { incidentId: incId }), row('m2')] : [],
    });
    await b.host.flush();
    const attached = b.incidents['attach']!.mock.calls.map((c) => [c[0], c[1]]);
    // m2 (stored, unlinked) and m3 (new row) both join the one incident; m1 already is on it
    expect(attached.every(([inc]) => inc === incId)).toBe(true);
    expect(attached.map(([, al]) => al)).toContain(ids.m2);
    expect(attached).toHaveLength(2);
    expect(userPickups(b)).toHaveLength(1);
    // the end comes from the replay, once, not from the restart (no close at the start-up time)
    expect(endOf(b)).toEqual(endOf(a));
    expect(b.incidents['close']!.mock.calls.every((c) => c[0] === incId)).toBe(true);
  });

  it('a stored row that began with seconds in the minute the replay finds its alarm is that alarm (F-9)', async () => {
    // the replay knows an alarm to the minute only; rows the live engine stored carry their seconds
    const calls = async (startedAt: number) => {
      const f = await make({
        heartbeat: T0 - 10 * M,
        history: history({ 4: 150, 3: 150 }),
        listRows: (filter) =>
          filter.startedFrom
            ? [
                storedRow({
                  startedAt: new Date(startedAt),
                  clearedAt: new Date(T0 - 2 * M - 30_000),
                  detail: {},
                }),
              ]
            : [],
      });
      await f.host.flush();
      return userPickups(f).length;
    };
    expect(await calls(T0 - 4 * M + 45_000)).toBe(0);
    // one that began in a later minute is not it
    expect(await calls(T0 - 3 * M + 45_000)).toBe(1);
  });

  describe('a replay over a row the live engine stored and that is still on (F-9)', () => {
    const INC = '0f0f0f0f-0000-4000-8000-000000000001';
    const on = (over: Record<string, unknown> = {}) =>
      openRow({ startedAt: new Date(T0 - 9 * M), incidentId: INC, ...over });
    const replay = async (opts: Parameters<typeof make>[0]) => {
      const f = await make({ heartbeat: T0 - 10 * M, noWait: true, ...opts });
      f.instances['storeCleared'] = jest.fn(async () => undefined);
      await f.host.ready;
      await f.host.flush();
      return f;
    };

    const ended = (over: Record<string, unknown> = {}) =>
      on({ state: 'cleared', clearedAt: new Date(T0 - 7 * M), incidentId: null, ...over });
    const rows =
      (...list: unknown[]) =>
      (filter: { startedFrom?: Date }) =>
        filter.startedFrom ? list : [];

    it('a stored, ended alarm without an incident gets one', async () => {
      const f = await replay({ history: history({ 9: 150, 8: 90 }), listRows: rows(ended()) });
      expect(userPickups(f)).toHaveLength(0);
      expect(f.incidents['create']).toHaveBeenCalledTimes(1);
      expect(f.incidents['attach']!.mock.calls.map((c) => c[1])).toEqual([OPEN_ID]);
    });

    it('one that began before the window gets one too', async () => {
      const f = await replay({
        history: history({ 9: 150, 8: 90 }),
        listRows: rows(ended({ startedAt: new Date(T0 - 12 * M) })),
      });
      expect(userPickups(f)).toHaveLength(0);
      expect(f.incidents['attach']!.mock.calls.map((c) => c[1])).toEqual([OPEN_ID]);
    });

    it('one that has an incident is left as it is', async () => {
      const f = await replay({
        history: history({ 9: 150, 8: 90 }),
        listRows: rows(ended({ incidentId: INC, ackState: 'normal' })),
      });
      for (const call of ['create', 'attach', 'close'])
        expect(f.incidents[call]).not.toHaveBeenCalled();
    });

    it.each([
      ['before', ['m2', 'm1']],
      ['after', ['m1', 'm2']],
    ])(
      'joins the incident that already holds another alarm of its group, read %s it',
      async (_name, devices) => {
        const other = '33333333-3333-4333-8333-333333333333';
        const f = await replay({
          devices,
          history: (from, to) => [
            ...history({ 9: 150, 8: 90 })(from, to),
            ...history({ 9: 150, 8: 90 }, 'm2')(from, to),
          ],
          listRows: rows(
            ended({ incidentId: INC }),
            ended({ id: other, deviceId: 'm2', incidentId: null }),
          ),
        });
        expect(f.incidents['create']).not.toHaveBeenCalled();
        expect(f.incidents['close']).not.toHaveBeenCalled();
        expect(f.incidents['attach']!.mock.calls.map((c) => [c[0], c[1]])).toEqual([[INC, other]]);
      },
    );

    it('leaves an incident it joined open while its alarms are still on', async () => {
      const still = { 9: 150, 8: 150, 7: 150, 6: 150, 5: 150, 4: 150, 3: 150, 2: 150, 1: 150 };
      const f = await replay({
        devices: ['m1', 'm2'],
        history: (from, to) => [...history(still)(from, to), ...history(still, 'm2')(from, to)],
        listRows: rows(
          on(),
          on({
            id: '33333333-3333-4333-8333-333333333333',
            deviceId: 'm2',
            incidentId: null,
          }),
        ),
      });
      expect(f.incidents['create']).not.toHaveBeenCalled();
      expect(f.incidents['close']).not.toHaveBeenCalled();
      expect(f.incidents['attach']!.mock.calls.map((c) => c[0])).toEqual([INC]);
    });

    it('links every stored alarm that one replayed alarm lies over, and only those without one', async () => {
      const row = (id: string, from: number, to: number, incidentId: string | null = null) =>
        ended({ id, startedAt: new Date(T0 - from), clearedAt: new Date(T0 - to), incidentId });
      const later = '33333333-3333-4333-8333-333333333333';
      const linked = '44444444-4444-4444-8444-444444444444';
      // minute readings show one alarm from 9 to 6 minutes ago; live there were three
      const f = await replay({
        history: history({ 9: 150, 8: 150, 7: 150, 6: 90, 5: 90 }),
        listRows: rows(
          row(OPEN_ID, 9 * M, 8 * M + 10_000),
          row(later, 8 * M - 20_000, 7 * M),
          row(linked, 7 * M - 10_000, 6 * M + 20_000, INC),
        ),
      });
      expect(f.incidents['attach']!.mock.calls.map((c) => c[1]).sort()).toEqual(
        [OPEN_ID, later].sort(),
      );
      expect(new Set(f.incidents['attach']!.mock.calls.map((c) => c[0])).size).toBe(1);
    });

    it('the next alarm of the rule still gets its incident', async () => {
      const f = await replay({
        history: history({ 9: 150, 8: 90, 7: 90, 6: 90, 5: 90, 4: 150, 3: 90, 2: 90 }),
        listRows: (filter) => (filter.startedFrom ? [on()] : []),
      });
      expect(userPickups(f)).toHaveLength(1);
      expect(f.incidents['attach']!.mock.calls.length).toBeGreaterThan(0);
      expect(f.incidents['create']).toHaveBeenCalled();
    });

    it('another meter of the same group joins the incident that row has', async () => {
      const f = await replay({
        devices: ['m1', 'm2'],
        history: (from, to) => [
          ...history({ 9: 150, 8: 90 })(from, to),
          ...history({ 9: 150, 8: 90 }, 'm2')(from, to),
        ],
        listRows: (filter) => (filter.startedFrom ? [on()] : []),
      });
      expect(userPickups(f).map((p) => p.deviceId)).toEqual(['m2']);
      expect(f.incidents['create']).not.toHaveBeenCalled();
      expect(f.incidents['attach']!.mock.calls.map((c) => c[0])).toEqual([INC]);
    });

    it('matches up to the minute after it began, not two', async () => {
      const at = async (ago: number) => {
        const f = await replay({
          history: history({ [ago]: 150 }),
          listRows: (filter) => (filter.startedFrom ? [on()] : []),
        });
        return userPickups(f).length;
      };
      expect(await at(8)).toBe(0);
      expect(await at(7)).toBe(1);
    });

    it('never matches an alarm that had ended before the row began', async () => {
      const f = await replay({
        rules: [ruleRec({}, { delayOnS: 60 })],
        history: history({ 9: 150, 8: 90, 7: 90 }),
        listRows: (filter) =>
          filter.startedFrom ? [on({ startedAt: new Date(T0 - 8 * M + 20_000) })] : [],
      });
      expect(f.instances['storeCleared']).toHaveBeenCalledTimes(1);
    });

    it('is found for a meter whose rule is split into its own group', async () => {
      const nominal = (v: number) => [
        { key: 'v_an', unit: 'V', meta: { nominal: v, tolerance_pct: 5 } },
      ];
      const f = await replay({
        rules: [ruleRec({ kind: 'voltage_ln', legacy: true, doc: {} })],
        devices: ['m1', 'm2'],
        tags: { m1: nominal(230), m2: nominal(120) },
        history: history({ 9: 150, 8: 120, 7: 120, 6: 120 }, 'm2'),
        listRows: (filter) =>
          filter.startedFrom
            ? [
                on({
                  deviceId: 'm2',
                  kind: 'voltage_ln',
                  level: 'hihi',
                  startedAt: new Date(T0 - 3 * M),
                }),
              ]
            : [],
      });
      expect(f.instances['storeCleared']).toHaveBeenCalledTimes(1);
    });

    it('is found for a demand rule, whose levels are stored under other names', async () => {
      const doc = {
        schemaVersion: 1,
        id: RULE_ID,
        type: 'demand_mdi',
        name: 'Demand',
        enabled: true,
        priority: 'high',
        scope: { kind: 'all' },
        delayOnS: 0,
        delayOffS: 0,
        source: { mode: 'meter', deviceId: 'm1' },
        warnPct: 80,
      };
      const demand = (ago: number, avg: number) => ({
        bucketMs: T0 - ago * M,
        deviceId: 'm1',
        tagKey: 'p_dmd_present',
        avg,
        quality: 0,
      });
      const f = await replay({
        rules: [ruleRec({ kind: 'demand_mdi', doc })],
        contractMdiKw: 100,
        history: (from, to) =>
          [demand(9, 85), demand(8, 10), demand(7, 10), demand(6, 10)].filter(
            (r) => r.bucketMs >= from && r.bucketMs < to,
          ),
        listRows: (filter) =>
          filter.startedFrom
            ? [on({ kind: 'demand_mdi', tagKey: 'p_dmd_present', startedAt: new Date(T0 - 3 * M) })]
            : [],
      });
      expect(f.instances['storeCleared']).toHaveBeenCalledTimes(1);
    });
  });

  it('a row the live engine raised just before is another occurrence, not a duplicate (review round 3, item 2)', async () => {
    const f = await make({
      heartbeat: T0 - 12 * M,
      history: history({ 6: 90, 5: 90, 4: 150, 3: 90, 2: 90 }),
      // live row from 11 minutes ago, cleared before the stop; no catch-up mark
      listRows: (filter) =>
        filter.startedFrom ? [storedRow({ startedAt: new Date(T0 - 11 * M), detail: {} })] : [],
    });
    await f.host.flush();
    expect(userPickups(f)).toHaveLength(1);
  });

  it('after a kill in the middle of the apply, every occurrence is present exactly once (review round 3, item 5)', async () => {
    const part = (device: string, byMinute: Record<number, number | null>) =>
      history(byMinute, device);
    const all = (from: number, to: number): BucketRow[] =>
      ['m1', 'm2', 'm3'].flatMap((d, i) =>
        part(d, { [20 - i]: 90, [10 - i]: 150, [5 - i]: 90 })(from, to),
      );
    const f = await make({
      heartbeat: T0 - 25 * M,
      devices: ['m1', 'm2', 'm3'],
      history: all,
      // m1 and m2 were stored by the killed run; m3's row never was
      listRows: (filter) =>
        filter.startedFrom
          ? [
              storedRow({ deviceId: 'm1', startedAt: new Date(T0 - 10 * M) }),
              storedRow({ deviceId: 'm2', startedAt: new Date(T0 - 9 * M) }),
            ]
          : [],
    });
    await f.host.flush();
    expect(userPickups(f).map((p) => [p.deviceId, p.at])).toEqual([['m3', new Date(T0 - 8 * M)]]);
  });

  it('a stop during phase 1 ends the start without hand-off or stop time; the next start replays the gap (review round 3, item 1)', async () => {
    const puts: [string, unknown][] = [];
    // eslint-disable-next-line prefer-const -- assigned after `make` returns; the callbacks read it later
    let fx: Fixture | undefined;
    const f = await make({
      heartbeat: T0 - 10 * M,
      noWait: true,
      puts,
      history: (from, to) => {
        void fx?.host.onModuleDestroy();
        return history({ 4: 150 })(from, to);
      },
    });
    fx = f;
    await f.host.ready;
    await f.host.flush();
    expect(userPickups(f)).toHaveLength(0);
    expect(puts.filter(([k]) => k === HEARTBEAT_KEY)).toEqual([]);
    expect(f.host.engine.snapshot(KEY)).toBeUndefined();
    // restart on the same data: the gap is replayed
    const g = await make({ heartbeat: T0 - 10 * M, history: history({ 4: 150 }) });
    await g.host.flush();
    expect(userPickups(g)).toHaveLength(1);
  });

  it('a stop during phase 2 keeps the stop time; the restart replays only what was not stored (review round 3, item 1)', async () => {
    const puts: [string, unknown][] = [];
    const two = history({ 11: 90, 9: 150, 8: 150, 6: 90, 5: 90, 4: 150, 3: 150, 2: 90 });
    const f = await make({
      heartbeat: T0 - 12 * M,
      noWait: true,
      puts,
      history: two,
    });
    f.instances['pickup']!.mockImplementationOnce(async (i: { id: string }) => {
      void f.host.onModuleDestroy();
      return { kind: 'opened', alarm: { id: i.id } };
    });
    await f.host.ready;
    await f.host.flush();
    expect(userPickups(f)).toHaveLength(1);
    expect(puts.filter(([k]) => k === HEARTBEAT_KEY)).toEqual([]);
    const g = await make({
      heartbeat: T0 - 12 * M,
      history: two,
      listRows: (filter) =>
        filter.startedFrom ? [storedRow({ startedAt: new Date(T0 - 9 * M) })] : [],
    });
    await g.host.flush();
    expect(userPickups(g).map((p) => p.at)).toEqual([new Date(T0 - 4 * M)]);
  });

  it('an alarm open at the stop, cleared by an interrupted catch-up, is not raised again by the repeat run (G2)', async () => {
    // the first run stored the row 13:30..13:47 style: it began before the window and its clear was written;
    // the breach in the history goes on, so a repeat run restoring from the DB sees a new pick-up at the window start
    const f = await make({
      heartbeat: T0 - 10 * M,
      history: history({ 10: 150, 9: 150, 8: 150, 7: 150, 6: 90, 5: 90 }),
      listRows: (filter) =>
        filter.startedFrom
          ? [
              storedRow({
                startedAt: new Date(T0 - 30 * M),
                clearedAt: new Date(T0 - 6 * M),
                detail: {},
              }),
            ]
          : [],
    });
    await f.host.flush();
    expect(userPickups(f)).toHaveLength(0);
    // a breach after the clear is a new occurrence
    const g = await make({
      heartbeat: T0 - 10 * M,
      history: history({ 10: 150, 9: 150, 6: 90, 5: 90, 4: 150, 3: 150, 2: 90 }),
      listRows: (filter) =>
        filter.startedFrom
          ? [
              storedRow({
                startedAt: new Date(T0 - 30 * M),
                clearedAt: new Date(T0 - 6 * M),
                detail: {},
              }),
            ]
          : [],
    });
    await g.host.flush();
    expect(userPickups(g).map((p) => p.at)).toEqual([new Date(T0 - 4 * M)]);
  });

  const windowsOf = (f: Fixture) =>
    ((f.pendingValue()?.['windows'] as { from: number; to: number }[] | undefined) ?? []).map(
      (w) => [w.from, w.to],
    );

  it('one dead letter keeps the window on record, the heartbeat keeps advancing, the next start replays only that window (review round 4, A)', async () => {
    const puts: [string, unknown][] = [];
    const f = await make({
      heartbeat: T0 - 10 * M,
      noWait: true,
      puts,
      history: history({ 4: 150, 3: 150 }),
    });
    f.instances['pickup']!.mockImplementation(async () => {
      throw new Error('disk full');
    });
    await f.host.ready;
    expect(f.host.deadLettered()).toBeGreaterThan(0);
    expect(puts.filter(([k]) => k === HEARTBEAT_KEY).length).toBeGreaterThan(0);
    expect(windowsOf(f)).toEqual([[T0 - 10 * M, T0]]);
    // next start: the heartbeat moved on; only the window on record and the new gap are read
    const calls: [number, number][] = [];
    const g = await make({
      heartbeat: T0 - 1 * M,
      pending: { windows: [{ from: T0 - 10 * M, to: T0 - 5 * M }] },
      history: (from, to) => {
        calls.push([from, to]);
        return history({})(from, to);
      },
    });
    await g.host.flush();
    expect(calls.length).toBeGreaterThan(0);
    // besides the windows, only the few minutes just before each are read (is its first normal minute a real end?)
    for (const [from, to] of calls)
      expect(
        (from >= T0 - 10 * M && to <= T0 - 5 * M) ||
          (from >= T0 - 1 * M && to <= T0) ||
          ([T0 - 10 * M, T0 - 1 * M].includes(to) && to - from <= 10 * M),
      ).toBe(true);
    expect(windowsOf(g)).toEqual([]);
  });

  it('a window on record keeps its start; a merged window is cut to the cap (review round 5, 3)', async () => {
    const calls: [number, number][] = [];
    const h = (from: number, to: number) => {
      calls.push([from, to]);
      return history({})(from, to);
    };
    await make({
      heartbeat: T0 - 1 * M,
      pending: { windows: [{ from: T0 - 30 * 60 * M, to: T0 - 6 * 60 * M, truncated: true }] },
      history: h,
    });
    expect(Math.min(...calls.map((c) => c[0]))).toBe(T0 - 30 * 60 * M);
    calls.length = 0;
    await make({
      heartbeat: T0 - 1 * M,
      pending: { windows: [{ from: T0 - 40 * 60 * M, to: T0 - 6 * 60 * M }] },
      history: h,
    });
    expect(Math.min(...calls.map((c) => c[0]))).toBe(T0 - 30 * 60 * M);
  });

  it('a failing window stays on record with the later gap; the heartbeat moves on (review round 5, 2)', async () => {
    const puts: [string, unknown][] = [];
    const f = await make({
      heartbeat: T0 - 10 * M,
      pending: { windows: [{ from: T0 - 30 * M, to: T0 - 20 * M }] },
      noWait: true,
      puts,
      history: (from, to) => {
        if (from < T0 - 15 * M) throw new Error('history down');
        return history({})(from, to);
      },
    });
    f.host.catchUpRetryMs = 0;
    await f.host.ready;
    // the later gap was replayed; only the failing window stays on record
    expect(windowsOf(f)).toEqual([[T0 - 30 * M, T0 - 20 * M]]);
    expect(puts.filter(([k]) => k === HEARTBEAT_KEY).length).toBeGreaterThan(0);
  });

  it('the sign of life does not move when the gap cannot be put on record (review round 5, 2)', async () => {
    const puts: [string, unknown][] = [];
    const a = await make({
      heartbeat: T0 - 10 * M,
      puts,
      failPendingPut: true,
      history: history({}),
    });
    expect(puts.filter(([k]) => k === HEARTBEAT_KEY)).toEqual([]);
    expect(a.host.lastCatchUp).toBeUndefined();
    const b = await make({
      heartbeat: T0 - 10 * M,
      puts,
      failSettingsGet: true,
      history: history({}),
    });
    expect(puts.filter(([k]) => k === HEARTBEAT_KEY)).toEqual([]);
    expect(b.host.lastCatchUp).toBeUndefined();
  });

  it('a stuck window does not hold the later gap; it stays on record over two starts (review round 6, 1)', async () => {
    const bad = (from: number, to: number) => {
      if (from < T0 - 15 * M) throw new Error('history down');
      return history({ 3: 150, 2: 150 })(from, to);
    };
    const f = await make({
      heartbeat: T0 - 10 * M,
      pending: { windows: [{ from: T0 - 30 * M, to: T0 - 20 * M }] },
      noWait: true,
      history: bad,
    });
    f.host.catchUpRetryMs = 0;
    await f.host.ready;
    await f.host.flush();
    expect(userPickups(f)).toHaveLength(1);
    expect(windowsOf(f)).toEqual([[T0 - 30 * M, T0 - 20 * M]]);
    // a second start: the same window is still there, a new gap is replayed again
    const g = await make({
      heartbeat: T0 - 5 * M,
      pending: f.pendingValue(),
      noWait: true,
      history: bad,
    });
    g.host.catchUpRetryMs = 0;
    await g.host.ready;
    await g.host.flush();
    expect(userPickups(g)).toHaveLength(1);
    expect(windowsOf(g)).toEqual([[T0 - 30 * M, T0 - 20 * M]]);
  });

  it('rows closed by the restore of a first start attempt never count as spans on the retry (review round 6, 3)', async () => {
    const opts = {
      heartbeat: T0 - 10 * M,
      failSettingsGet: true,
      history: history({ 10: 150, 9: 150, 8: 150, 7: 90 }),
      listRows: (filter: { startedFrom?: Date }) =>
        filter.startedFrom
          ? [storedRow({ startedAt: new Date(T0 - 30 * M), clearedAt: new Date(T0), detail: {} })]
          : [],
    };
    const f = await make(opts);
    // the first attempt failed (settings unreadable); the retry comes later, with the clock moved on
    opts.failSettingsGet = false;
    f.now.t = T0 + 31_000;
    f.host.ready = (f.host as any).start();
    await f.host.ready;
    await f.host.flush();
    expect(userPickups(f).map((p) => p.at)).toEqual([new Date(T0 - 10 * M)]);
  });

  it('an old window on record is replayed from nothing; the live row and the live engine are untouched (review round 7, 1)', async () => {
    const liveRow = () => openRow({ startedAt: new Date(T0 - 30 * M) });
    const f = await make({
      heartbeat: T0 - 10 * M,
      pending: { windows: [{ from: T0 - 300 * M, to: T0 - 240 * M }] },
      activeRows: [liveRow()],
      // normal in the old window; the live alarm goes on in the new gap
      history: (from, to) =>
        from < T0 - 100 * M
          ? history({})(from, to)
          : history({
              10: 150,
              9: 150,
              8: 150,
              7: 150,
              6: 150,
              5: 150,
              4: 150,
              3: 150,
              2: 150,
              1: 150,
            })(from, to),
    });
    await f.host.flush();
    expect(f.instances['dropout']).not.toHaveBeenCalled();
    expect(userPickups(f)).toHaveLength(0);
    expect(f.host.engine.snapshot(KEY)).toMatchObject({ state: 'active_unacked' });
    expect(f.host.engine.snapshot(KEY)?.startedAt).toBe(T0 - 30 * M);
    expect(windowsOf(f)).toEqual([]);
  });

  it('a repeat run after a stop in the apply: the catch-up row left open keeps its start and stays active (review round 9)', async () => {
    const C = '33333333-3333-4333-8333-333333333333';
    const row = () =>
      openRow({
        id: C,
        startedAt: new Date(T0 - 4 * M),
        lastPickupAt: new Date(T0 - 4 * M),
        detail: { foundOnCatchUp: true },
      });
    const f = await make({
      heartbeat: T0 - 10 * M,
      pending: { windows: [{ from: T0 - 10 * M, to: T0 }] },
      activeRows: [row()],
      listRows: (filter) => (filter.startedFrom ? [row()] : []),
      history: history({
        10: 90,
        9: 90,
        8: 90,
        7: 90,
        6: 90,
        5: 90,
        4: 150,
        3: 150,
        2: 150,
        1: 150,
      }),
    });
    await f.host.flush();
    expect(f.instances['dropout']!.mock.calls.filter((c) => c[0] === C)).toEqual([]);
    expect(userPickups(f)).toHaveLength(0);
    expect(f.host.engine.snapshot(KEY)).toMatchObject({ state: 'active_unacked' });
    expect(f.host.engine.snapshot(KEY)?.startedAt).toBe(T0 - 4 * M);
  });

  describe('a repeat run over a catch-up row the interrupted run left open (review round 10)', () => {
    const C = '33333333-3333-4333-8333-333333333333';
    const run = async (hist: Record<number, number>) => {
      const row = () =>
        openRow({
          id: C,
          startedAt: new Date(T0 - 4 * M),
          lastPickupAt: new Date(T0 - 4 * M),
          detail: { foundOnCatchUp: true },
        });
      const f = await make({
        heartbeat: T0 - 10 * M,
        pending: { windows: [{ from: T0 - 10 * M, to: T0 }] },
        activeRows: [row()],
        listRows: (filter) => (filter.startedFrom ? [row()] : []),
        history: history(hist),
      });
      await f.host.flush();
      return f;
    };
    const base = { 10: 90, 9: 90, 8: 90, 7: 90, 6: 90, 5: 90, 4: 150, 3: 150 };
    const drops = (f: Fixture) =>
      f.instances['dropout']!.mock.calls.map((c) => [c[0] as string, (c[1] as Date).getTime()]);

    it('it clears later in the window: the clear is written on that row at its time, nothing stays open', async () => {
      const f = await run({ ...base, 2: 90, 1: 90 });
      expect(drops(f)).toEqual([[C, T0 - 2 * M]]);
      expect(userPickups(f)).toHaveLength(0);
      expect(f.host.engine.snapshot(KEY)?.state ?? 'normal').not.toMatch(/^active/);
    });

    it('it clears and comes back: that row is cleared, a new row starts at the return, the engine is on the new row', async () => {
      const f = await run({ ...base, 2: 90, 1: 150 });
      expect(drops(f)).toEqual([[C, T0 - 2 * M]]);
      const picks = userPickups(f);
      expect(picks.map((p) => p.at)).toEqual([new Date(T0 - 1 * M)]);
      expect(picks[0]!.id).not.toBe(C);
      expect(f.host.engine.snapshot(KEY)).toMatchObject({ state: 'active_unacked' });
      expect((f.host as any).meta.get(KEY).id).toBe(picks[0]!.id);
    });
  });

  it('an old window never adopts an open stored row the live engine tracks: DB and engine agree, an ack reaches it (review round 11)', async () => {
    const C = '33333333-3333-4333-8333-333333333333';
    const byMin: Record<number, number> = {};
    for (let a = 300; a > 240; a--) byMin[a] = a > 280 ? 90 : a > 260 ? 150 : 90;
    for (let a = 10; a >= 1; a--) byMin[a] = 150;
    const row = () =>
      openRow({
        id: C,
        startedAt: new Date(T0 - 280 * M),
        lastPickupAt: new Date(T0 - 280 * M),
        detail: { foundOnCatchUp: true },
      });
    const f = await make({
      heartbeat: T0 - 10 * M,
      pending: { windows: [{ from: T0 - 300 * M, to: T0 - 240 * M }] },
      activeRows: [row()],
      listRows: (filter) => (filter.startedFrom ? [row()] : []),
      history: history(byMin),
    });
    await f.host.flush();
    // the row stays open in the database and in the engine; the old window wrote nothing for it
    expect(f.instances['dropout']!.mock.calls.filter((c) => c[0] === C)).toEqual([]);
    expect(f.host.engine.snapshot(KEY)).toMatchObject({ state: 'active_unacked' });
    expect((f.host as any).idToKey.get(C)).toBe(KEY);
    expect((f.host as any).meta.get(KEY).id).toBe(C);
    // an acknowledge by id reaches the engine
    f.host.applyAck(C, { by: 'Operator', actorId: null }, 'seen', f.now.t);
    expect(f.host.engine.snapshot(KEY)).toMatchObject({ state: 'active_acked' });
  });

  it('a restart in the same minute as a recorded window end, or a clock gone back, still treats it as old (review round 8, 1)', async () => {
    const liveRow = () =>
      openRow({ startedAt: new Date(T0 - 20_000), lastPickupAt: new Date(T0 - 20_000) });
    for (const [hb, nowT] of [
      [T0 + 30_000, T0 + 45_000],
      [T0 + 30_000, T0 - 90_000],
    ]) {
      const f = await make({
        heartbeat: hb,
        pending: { windows: [{ from: T0 - 10 * M, to: T0 }] },
        activeRows: [liveRow()],
        noWait: true,
        history: history({ 9: 90, 8: 90, 3: 90, 1: 90 }),
      });
      f.now.t = nowT;
      await f.host.ready;
      await f.host.flush();
      expect(f.instances['dropout']!.mock.calls.filter((c) => c[0] === OPEN_ID)).toEqual([]);
      expect(f.host.engine.snapshot(KEY)).toMatchObject({ state: 'active_unacked' });
    }
  });

  it('an older window publishes no incident frame and leaves no meta behind, also when it fails (review round 8, 2, 3)', async () => {
    const old = history({ 280: 150, 279: 150, 278: 90 });
    const f = await make({
      heartbeat: T0 - 1 * M,
      pending: { windows: [{ from: T0 - 300 * M, to: T0 - 240 * M }] },
      history: (from, to) => (from < T0 - 100 * M ? old(from, to) : history({})(from, to)),
    });
    await f.host.flush();
    expect(f.published.filter((p) => p.event === 'incident')).toEqual([]);
    expect([...(f.host as any).meta.keys()].filter((k: string) => k.includes('#old'))).toEqual([]);
    // an old window that fails after its rows were queued
    const g = await make({
      heartbeat: T0 - 1 * M,
      pending: { windows: [{ from: T0 - 300 * M, to: T0 - 240 * M }] },
      noWait: true,
      history: (from, to) => (from < T0 - 100 * M ? old(from, to) : history({})(from, to)),
    });
    g.instances['pickup']!.mockImplementation(async () => {
      throw new Error('disk full');
    });
    await g.host.ready;
    await g.host.flush();
    expect(g.host.deadLettered()).toBeGreaterThan(0);
    expect([...(g.host as any).meta.keys()].filter((k: string) => k.includes('#old'))).toEqual([]);
    expect([...(g.host as any).idToKey.values()].filter((k: string) => k.includes('#old'))).toEqual(
      [],
    );
  });

  it('an old window stores its own occurrence under keys of its own, and skips one that is open now (review round 7, 1)', async () => {
    const old = history({ 280: 150, 279: 150, 278: 90 });
    const a = await make({
      heartbeat: T0 - 1 * M,
      pending: { windows: [{ from: T0 - 300 * M, to: T0 - 240 * M }] },
      history: (from, to) => (from < T0 - 100 * M ? old(from, to) : history({})(from, to)),
    });
    await a.host.flush();
    expect(userPickups(a).map((p) => p.at)).toEqual([new Date(T0 - 280 * M)]);
    expect(a.host.engine.snapshot(KEY)).toBeUndefined();
    // the same occurrence while the alarm is open now: not merged into the live row
    const b = await make({
      heartbeat: T0 - 1 * M,
      pending: { windows: [{ from: T0 - 300 * M, to: T0 - 240 * M }] },
      activeRows: [openRow({ startedAt: new Date(T0 - 30 * M) })],
      history: (from, to) => (from < T0 - 100 * M ? old(from, to) : history({ 1: 150 })(from, to)),
    });
    await b.host.flush();
    expect(userPickups(b)).toHaveLength(0);
    expect(b.instances['dropout']).not.toHaveBeenCalled();
  });

  it('an alarm open at the stop that clears in the gap and breaches again is raised again (G3)', async () => {
    const f = await make({
      heartbeat: T0 - 10 * M,
      activeRows: [openRow()],
      history: history({ 10: 150, 9: 150, 8: 90, 7: 90, 6: 150, 5: 150, 4: 90 }),
      listRows: (filter) =>
        filter.startedFrom ? [openRow({ startedAt: new Date(T0 - 30 * M) })] : [],
    });
    await f.host.flush();
    expect(userPickups(f).map((p) => p.at)).toEqual([new Date(T0 - 6 * M)]);
  });

  it('the same when the restore had closed the row (cleared at the start time) (G3)', async () => {
    const f = await make({
      heartbeat: T0 - 10 * M,
      history: history({ 10: 150, 9: 150, 8: 90, 7: 90, 6: 150, 5: 150, 4: 90 }),
      listRows: (filter) =>
        filter.startedFrom
          ? [storedRow({ startedAt: new Date(T0 - 30 * M), clearedAt: new Date(T0), detail: {} })]
          : [],
    });
    await f.host.flush();
    expect(userPickups(f).map((p) => p.at)).toEqual([new Date(T0 - 10 * M), new Date(T0 - 6 * M)]);
  });

  it('writes that cannot keep up hand over what was applied; a live breach then opens a fresh row (review round 5, 4)', async () => {
    const f = await make({
      heartbeat: T0 - 10 * M,
      noWait: true,
      history: history({ 9: 150, 8: 90, 7: 90, 6: 150, 5: 90, 4: 90 }),
    });
    f.host.catchUpDrainMs = 50;
    f.host.catchUpRetryMs = 0;
    let n = 0;
    f.instances['pickup']!.mockImplementation(async (i: { id: string }) => {
      n += 1;
      if (n === 1) await new Promise((r) => setTimeout(r, 300));
      return { kind: 'opened', alarm: { id: i.id } };
    });
    await f.host.ready;
    const first = userPickups(f)[0].id;
    await new Promise((r) => setTimeout(r, 400));
    await step(f, 'm1', 'v_an', 150);
    await step(f, 'm1', 'v_an', 150);
    await step(f, 'm1', 'v_an', 150);
    await f.host.flush();
    const ids = userPickups(f).map((p) => p.id);
    expect(ids.length).toBeGreaterThanOrEqual(2);
    expect(ids[ids.length - 1]).not.toBe(first);
    expect(windowsOf(f)).toEqual([[T0 - 10 * M, T0]]);
  });

  it('the stop time includes alarm activity just after the last sign of life, and no later (review round 4, B)', async () => {
    const hb = T0 - 10 * M - 10_000;
    const within = (at: number) => (q: { from?: Date; to?: Date }) =>
      q.from && q.to && at >= q.from.getTime() && at <= q.to.getTime()
        ? [{ time: new Date(at) }]
        : [];
    const a = await make({
      heartbeat: hb,
      history: history({}),
      transitions: within(hb + 15_000),
    });
    expect(a.host.lastCatchUp?.window.fromMs).toBe(T0 - 9 * M);
    const b = await make({
      heartbeat: hb,
      history: history({}),
      transitions: within(hb + 90_000),
    });
    expect(b.host.lastCatchUp?.window.fromMs).toBe(T0 - 10 * M);
  });

  it('a database that is down does not hold the start: it hands over and keeps the window pending (review round 4, C)', async () => {
    const puts: [string, unknown][] = [];
    const f = await make({
      heartbeat: T0 - 10 * M,
      noWait: true,
      puts,
      history: history({ 4: 150, 3: 150 }),
    });
    f.host.catchUpDrainMs = 50;
    f.instances['pickup']!.mockImplementation(() => new Promise(() => undefined));
    await f.host.ready;
    expect(puts.filter(([k]) => k === HEARTBEAT_KEY).length).toBeGreaterThan(0);
    expect(windowsOf(f)).toEqual([[T0 - 10 * M, T0]]);
  });

  it('an announcement a stopped run did not send goes out at the next start, then the window is cleared (review round 4, E)', async () => {
    const notified: [string, string][] = [];
    const f = await make({
      heartbeat: T0 - 1 * M,
      pending: { windows: [], notify: [OPEN_ID] },
      activeRows: [openRow()],
      history: history({}),
      notified,
    });
    await f.host.flush();
    expect(notified.map((n) => n[1])).toContain(OPEN_ID);
    expect(windowsOf(f)).toEqual([]);
    expect(f.pendingValue()?.['notify']).toBeUndefined();
  });

  it('the found alarm is announced after its rows are stored (review round 3, item 9)', async () => {
    const f = await make({
      heartbeat: T0 - 10 * M,
      history: history({ 4: 150, 3: 150 }),
      notified: [],
      noWait: true,
    });
    f.instances['pickup']!.mockImplementationOnce(async (i: { id: string }) => {
      await new Promise((r) => setTimeout(r, 30));
      f.log.push('stored');
      return { kind: 'opened', alarm: { id: i.id } };
    });
    await f.host.ready;
    expect(f.log.indexOf('stored')).toBeGreaterThan(-1);
    expect(f.log.indexOf('stored')).toBeLessThan(f.log.indexOf('notify'));
  });

  it('an operator action during the replay is not marked as found on catch-up, and a found row keeps the mark in later frames (review round 3, items 4, 6)', async () => {
    // eslint-disable-next-line prefer-const -- assigned after `make` returns; the callbacks read it later
    let fx: Fixture | undefined;
    const f = await make({
      heartbeat: T0 - 10 * M,
      activeRows: [openRow()],
      noWait: true,
      history: (from, to) => {
        if (fx) fx.host.applyAck(OPEN_ID, { by: 'Operator', actorId: null }, 'seen', T0);
        return history({ 9: 150, 8: 90, 7: 90, 4: 150, 3: 150 })(from, to);
      },
    });
    fx = f;
    await f.host.ready;
    const frames = f.published.filter((p) => p.event === 'alarm').map((p) => p.data);
    const ack = frames.find((x: any) => x.transition === 'ack' && x.alarm.id === OPEN_ID);
    expect(ack).toBeDefined();
    expect(ack.alarm.detail).not.toHaveProperty('foundOnCatchUp');
    const found = frames.find((x: any) => x.transition === 'pickup' && x.alarm.ruleId === RULE_ID);
    expect(found.alarm.detail).toMatchObject({ foundOnCatchUp: true });
    // a later live frame of the found row (an acknowledge) still says so
    fx.host.applyAck(found.alarm.id, { by: 'Operator', actorId: null }, null, T0);
    const later = f.published
      .filter((p) => p.event === 'alarm')
      .map((p) => p.data)
      .filter((x: any) => x.alarm.id === found.alarm.id && x.transition === 'ack');
    expect(later[0].alarm.detail).toMatchObject({ foundOnCatchUp: true });
  });

  it('an acknowledge of the old row does not touch a newer occurrence the replay found (review round 3, item 6)', async () => {
    // eslint-disable-next-line prefer-const -- assigned after `make` returns; the callbacks read it later
    let fx: Fixture | undefined;
    let n = 0;
    const f = await make({
      heartbeat: T0 - 3 * 60 * M,
      activeRows: [openRow()],
      noWait: true,
      history: (from, to) => {
        n += 1;
        // the third read: the replay has long left the old occurrence and raised a new one
        if (fx && n === 3) fx.host.applyAck(OPEN_ID, { by: 'Operator', actorId: null }, null, T0);
        return history({ 179: 150, 175: 90, 170: 90, 160: 150 })(from, to);
      },
    });
    fx = f;
    await f.host.ready;
    expect(f.host.engine.snapshot(KEY)).toMatchObject({ state: 'active_unacked', episode: 2 });
  });

  it('readings arriving during the replay are kept as the latest per tag only (review round 3, smaller)', async () => {
    // eslint-disable-next-line prefer-const -- assigned after `make` returns; the callbacks read it later
    let fx: Fixture | undefined;
    let size = -1;
    const f = await make({
      heartbeat: T0 - 10 * M,
      noWait: true,
      history: (from, to) => {
        if (fx && size < 0) {
          for (let i = 0; i < 50; i++) fx.feed('m1', 'v_an', 100 + i);
          size = (fx.host as any).pendingLatest.size;
        }
        return history({})(from, to);
      },
    });
    fx = f;
    await f.host.ready;
    expect(size).toBe(1);
  });

  it('a chattering rule over hours cannot overflow the write queue and lose rows (review A, item 4)', async () => {
    const byMinute: Record<number, number> = {};
    for (let a = 1; a <= 240; a++) byMinute[a] = a % 2 === 0 ? 150 : 90;
    const f = await make({
      heartbeat: T0 - 241 * M,
      history: history(byMinute),
      noWait: true,
    });
    Object.assign(f.host.limits, { hardCap: 20, stepCap: 60 });
    await f.host.ready;
    await f.host.flush();
    expect(f.host.writeStats().dropped).toBe(0);
    expect(userPickups(f)).toHaveLength(120);
  });

  it('a rule rebuild asked for during the replay waits for the hand-off (review A, item 5)', async () => {
    // eslint-disable-next-line prefer-const -- assigned after `make` returns; the history callback reads it later
    let fx: Fixture | undefined;
    let during: Promise<void> | undefined;
    const f = await make({
      heartbeat: T0 - 10 * M,
      noWait: true,
      history: (from, to) => {
        if (fx && !during) {
          fx.saved();
          during = fx.host.requestRebuild();
        }
        return history({ 4: 150 })(from, to);
      },
    });
    fx = f;
    await f.host.ready;
    await during;
    await f.host.requestRebuild();
    await f.host.flush();
    expect(userPickups(f)).toHaveLength(1);
  });

  it('two occurrences of the same rule in one gap are two rows with their own times (review F1)', async () => {
    const f = await make({
      heartbeat: T0 - 12 * M,
      // over the limit 9..7 minutes ago and again 4..3 minutes ago
      history: history({
        11: 90,
        9: 150,
        8: 150,
        7: 150,
        6: 90,
        5: 90,
        4: 150,
        3: 150,
        2: 90,
        1: 90,
      }),
    });
    await f.host.flush();
    const [p1, p2] = userPickups(f);
    expect(userPickups(f)).toHaveLength(2);
    expect(p1!.at).toEqual(new Date(T0 - 9 * M));
    expect(p2!.at).toEqual(new Date(T0 - 4 * M));
    expect(p1!.id).not.toBe(p2!.id);
    const drops = f.instances['dropout']!.mock.calls.filter((c) => [p1!.id, p2!.id].includes(c[0]));
    expect(drops.map((c) => [c[0], c[1]])).toEqual([
      [p1!.id, new Date(T0 - 6 * M)],
      [p2!.id, new Date(T0 - 2 * M)],
    ]);
  });

  it('the notifier sees the found-on-catch-up mark (review F4)', async () => {
    const notifiedDto: AlarmV2Dto[] = [];
    const f = await make({
      heartbeat: T0 - 10 * M,
      history: history({ 4: 150, 3: 150 }),
      notifiedDto,
    });
    expect(notifiedDto).toHaveLength(1);
    expect(notifiedDto[0]!.detail).toMatchObject({ foundOnCatchUp: true });
    expect(f.published.filter((p) => p.event === 'alarm').map((p) => p.data.alarm.detail)).toEqual(
      expect.arrayContaining([expect.objectContaining({ foundOnCatchUp: true })]),
    );
  });
});

describe('N-12 two alarm levels in the engine host', () => {
  const ROW = '22222222-2222-4222-8222-222222222222';
  /** The seeded W5 rule with every value empty: it follows "Limits and targets". */
  const seeded = (kind: string, params: Record<string, null>) =>
    ruleRec({
      name: kind === 'voltage_ln' ? 'Phase voltage' : 'Power factor',
      kind,
      legacy: true,
      params,
      doc: {},
    });
  const volts = seeded('voltage_ln', { nominalV: null, tolPct: null });
  const openRow = (over: Record<string, unknown> = {}) => ({
    id: ROW,
    siteId: 's1',
    ruleId: RULE_ID,
    ruleRevision: 3,
    kind: 'voltage_ln',
    level: 'hihi',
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
    lastValue: 260,
    setpoint: 253,
    unit: 'V',
    direction: 'high',
    detail: {},
    extremeValue: 260,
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
  const on = (f: Fixture) =>
    f.host.engine
      .snapshots()
      .filter((s) => s.ruleId === RULE_ID)
      .filter((s) => s.state === 'active_unacked' || s.state === 'active_acked')
      .map((s) => s.level);

  /** Stored pick-ups of the rule under test (built-in system alarms are not counted). */
  const pickups = (f: Fixture) =>
    f.instances['pickup']!.mock.calls.filter((c) => c[0].kind !== 'system');

  it('an open alarm survives a restart and no warning is added next to it', async () => {
    const f = await make({ rules: [volts], activeRows: [openRow()] });
    await step(f, 'm1', 'v_an', 260);
    expect(on(f)).toEqual(['hihi']);
    await f.host.flush(1000);
    expect(pickups(f)).toEqual([]);
    expect(f.instances['dropout']).not.toHaveBeenCalled();
  });

  it('the warning row that the database keeps under another id is the one closed', async () => {
    const OTHER = '77777777-7777-4777-8777-777777777777';
    const f = await make({ rules: [volts] });
    f.instances['pickup']!.mockImplementation(async (i: { id: string; level: string }) => ({
      kind: 'updated',
      alarm: { id: i.level === 'hi' ? OTHER : i.id },
    }));
    // both transitions are queued before the warning's write has answered
    await step(f, 'm1', 'v_an', 245);
    await step(f, 'm1', 'v_an', 260);
    await f.host.flush(1000);
    expect(f.instances['dropout']!.mock.calls).toEqual([
      [OTHER, expect.any(Date), 245, 'raised_to_alarm'],
    ]);
    await f.host.onModuleDestroy();
  });

  describe('beside other rules', () => {
    const node = (id: string, parentId: string | null, kind: string, over: object) => ({
      id,
      parentId,
      kind,
      name: id,
      sortOrder: 0,
      deviceId: null,
      isTotal: false,
      tariffTag: null,
      ...over,
    });
    const incomer = [
      node('site', null, 'site', { path: '/site/' }),
      node('i1', 'site', 'meter', { deviceId: 'm1', isTotal: true, path: '/site/i1/' }),
    ];
    const demandId = '33333333-3333-4333-8333-333333333333';
    const demand = (over: Record<string, unknown> = {}) =>
      ruleRec({
        id: demandId,
        kind: 'demand_mdi',
        name: 'Demand',
        doc: {
          schemaVersion: 1,
          id: demandId,
          type: 'demand_mdi',
          name: 'Demand',
          enabled: true,
          priority: 'medium',
          scope: { kind: 'all' },
          delayOnS: 0,
          delayOffS: 0,
          ...over,
        },
      });
    const levels = (f: Fixture, ruleId: string) =>
      f.host.engine
        .snapshots()
        .filter((s) => s.ruleId === ruleId)
        .filter((s) => s.state === 'active_unacked' || s.state === 'active_acked')
        .map((s) => s.level);

    it("a demand rule without percentages follows the site's two levels", async () => {
      const f = await make({
        rules: [demand()],
        nodes: incomer,
        contractMdiKw: 1000,
        limits: { mdi_warning_pct: 70, mdi_alarm_pct: 80 },
      });
      await step(f, 'm1', 'p_dmd_present', 750);
      expect(levels(f, demandId)).toEqual(['warn']);
      await f.host.onModuleDestroy();
    });

    it('a warning typed into the demand rule ends the alarm level it no longer has', async () => {
      const f = await make({ rules: [demand()], nodes: incomer, contractMdiKw: 1000 });
      await step(f, 'm1', 'p_dmd_present', 950);
      expect(levels(f, demandId)).toEqual(['high']);
      f.setRules([demand({ warnPct: 80 })]);
      await f.host.requestRebuild();
      await step(f, 'm1', 'p_dmd_present', 950);
      expect(levels(f, demandId)).toEqual(['warn']);
      await f.host.onModuleDestroy();
    });

    it("a user's rule at the built-in limit reports it alone", async () => {
      const mine = ruleRec(
        { id: demandId },
        {
          id: demandId,
          tagKey: 'v_ln_avg',
          phaseTagKeys: ['v_an', 'v_bn', 'v_cn'],
          levels: { hi: { setpoint: 253, priority: 'high' } },
        },
      );
      const f = await make({ rules: [volts, mine] });
      await step(f, 'm1', 'v_an', 260);
      await step(f, 'm1', 'v_an', 260);
      expect(levels(f, demandId)).toEqual(['hi']);
      expect(on(f)).toEqual([]);
      await f.host.onModuleDestroy();
    });
  });

  it('a warning that becomes an alarm is stored as such', async () => {
    const f = await make({ rules: [volts] });
    await step(f, 'm1', 'v_an', 245);
    expect(on(f)).toEqual(['hi']);
    await step(f, 'm1', 'v_an', 260);
    expect(on(f)).toEqual(['hihi']);
    await f.host.flush(1000);
    expect(pickups(f)).toHaveLength(2);
    expect(f.instances['dropout']!.mock.calls.map((c) => c[3])).toEqual(['raised_to_alarm']);
  });

  it('a changed limit takes effect on the open alarm without a restart', async () => {
    const limits: Record<string, number> = {};
    const f = await make({ rules: [volts], limits });
    await step(f, 'm1', 'v_an', 260);
    expect(on(f)).toEqual(['hihi']);
    Object.assign(limits, {
      voltage_warning_deviation_pct: 20,
      voltage_alarm_deviation_pct: 30,
    });
    await f.host.requestRebuild();
    await step(f, 'm1', 'v_an', 260);
    expect(on(f)).toEqual([]);
  });

  it('an open row of the old single power factor level is closed and raised again as the alarm level', async () => {
    const f = await make({
      rules: [seeded('power_factor', { min: null })],
      activeRows: [
        openRow({ kind: 'pf_min', level: '', tagKey: 'pf_total', direction: 'low', unit: '' }),
      ],
    });
    expect(f.instances['dropout']).toHaveBeenCalledWith(
      ROW,
      expect.any(Date),
      260,
      'startup_close',
    );
    await step(f, 'm1', 'pf_total', 0.5);
    expect(on(f)).toEqual(['lolo']);
  });
});

describe('F-12b: meter-offline messages are held for 60 s (owner answer G4)', () => {
  const MIN = 60_000;
  const line = (id: string, t: number, devices: string[]) => ({
    id,
    time: new Date(t).toISOString(),
    kind: 'line_down',
    device_id: null,
    detail: { connection: 'gw1', devices },
  });
  const up = (id: string, t: number) => ({
    id,
    time: new Date(t).toISOString(),
    kind: 'line_restored',
    device_id: null,
    detail: { connection: 'gw1' },
  });
  type F = Awaited<ReturnType<typeof make>>;
  const poll = async (f: F, events: unknown[]) => {
    (
      f.host as unknown as { history: { eventsSince: jest.Mock } }
    ).history.eventsSince.mockResolvedValueOnce(events);
    await f.host.pollEvents(f.now.t);
  };
  const tickAt = async (f: F, t: number) => {
    f.now.t = t;
    await f.host.tick(t);
  };
  /** The meters go offline; their alarms pick up after the 15 s delay. */
  const offline = async (f: F, ...meters: string[]) => {
    for (const m of meters) {
      f.device(m, true);
      f.device(m, false);
    }
    await tickAt(f, T0 + 15_000);
    return T0 + 15_000;
  };
  const setup = async (
    devices: string[] = ['m1', 'm2'],
    extra: Parameters<typeof make>[0] = {},
  ) => {
    const notifiedDto: AlarmV2Dto[] = [];
    const notifiedIncidents: string[] = [];
    const f = await make({ devices, notifiedDto, notifiedIncidents, ...extra });
    return { f, notifiedDto, notifiedIncidents };
  };

  it('the alarm is on screen at once; the message goes at 60 s, not before', async () => {
    const { f, notifiedDto, notifiedIncidents } = await setup();
    const at = await offline(f, 'm1');
    expect(alarmFrames(f, 'comm_loss')).toHaveLength(1);
    await tickAt(f, at + 59_999);
    expect(notifiedDto).toHaveLength(0);
    expect(notifiedIncidents).toHaveLength(0);
    await tickAt(f, at + 60_000);
    expect(notifiedDto.map((a) => a.kind)).toEqual(['comm_loss']);
    expect(notifiedIncidents).toHaveLength(1);
    await tickAt(f, at + 2 * MIN);
    expect(notifiedDto).toHaveLength(1);
  });

  it('a meter that answers again within the time sends nothing', async () => {
    const { f, notifiedDto, notifiedIncidents } = await setup();
    const at = await offline(f, 'm1');
    f.now.t = at + 30_000;
    f.device('m1', true);
    await tickAt(f, at + 60_000);
    expect(notifiedDto).toHaveLength(0);
    expect(notifiedIncidents).toHaveLength(0);
  });

  it('a line alarm within the time: only the line is announced', async () => {
    const { f, notifiedDto, notifiedIncidents } = await setup();
    const at = await offline(f, 'm1', 'm2');
    f.now.t = at + 40_000;
    await poll(f, [line('aaaaaaaa-0000-4000-8000-0000000000f1', at + 30_000, ['m1', 'm2'])]);
    await tickAt(f, at + 2 * MIN);
    expect(notifiedDto.map((a) => a.kind)).toEqual(['system']);
    expect(notifiedIncidents).toHaveLength(0);
  });

  it('a restart in the middle of a hold still sends it, at the time it was due', async () => {
    const puts: [string, unknown][] = [];
    const first = await setup(['m1', 'm2'], { puts });
    const at = await offline(first.f, 'm1');
    await first.f.host.flush();
    const held = puts.filter(([k]) => k === HELD_KEY).at(-1)![1] as {
      items: { id: string; due: number }[];
    };
    expect(held.items).toEqual([{ id: expect.stringMatching(UUID_RE), due: at + 60_000 }]);
    const stored = first.f.instances['pickup']!.mock.calls.map(
      (c) => c[0] as { id: string; kind: string; ruleId: string },
    );
    const comm = stored.find((p) => p.kind === 'comm_loss')!;
    await first.f.host.onModuleDestroy();

    const second = await setup(['m1', 'm2'], {
      held,
      activeRows: [
        storedRow({
          id: comm.id,
          kind: 'comm_loss',
          ruleId: comm.ruleId,
          deviceId: 'm1',
          level: '',
          category: 'system_health',
          priority: 'high',
          tagKey: null,
          direction: 'lost',
          detail: { ruleName: 'Meter communication lost' },
        }),
      ],
    });
    await tickAt(second.f, at + 59_999);
    expect(second.notifiedDto).toHaveLength(0);
    await tickAt(second.f, at + 60_000);
    expect(second.notifiedDto.map((a) => a.id)).toEqual([comm.id]);
  });

  it('the data-gap record: linked both ways, each meter listed, never announced', async () => {
    const { f, notifiedDto } = await setup(['m1', 'm2'], {
      // even raised to High by an engineer, it only explains the line alarm: no message
      rules: [
        {
          ...ruleRec(),
          name: 'sys.line_gap',
          isSystemOverride: true,
          priority: 'high',
          enabled: true,
        },
      ],
    });
    f.now.t = T0 + MIN;
    await poll(f, [line('aaaaaaaa-0000-4000-8000-0000000000f2', T0 + MIN, ['m1', 'm2'])]);
    f.now.t = T0 + 13 * MIN;
    await poll(f, [up('aaaaaaaa-0000-4000-8000-0000000000f3', T0 + 13 * MIN)]);
    f.device('m1', true);
    (
      f.host as unknown as { health: { dataHealth: jest.Mock } }
    ).health.dataHealth.mockResolvedValue([
      { deviceId: 'm1', pct: 40 },
      { deviceId: 'm2', pct: 40 },
    ]);
    await f.host.runHealth(T0 + 14 * MIN);
    await f.host.flush();
    const picked = f.instances['pickup']!.mock.calls.map(
      (c) => c[0] as { id: string; ruleId: string; detail: Record<string, unknown> },
    );
    const lineAlarm = picked.find((p) => p.ruleId === systemRuleUuid('sys.line_down'))!;
    const record = picked.find((p) => p.ruleId === systemRuleUuid('sys.line_gap'))!;
    expect(record.detail).toMatchObject({
      linkedAlarmId: lineAlarm.id,
      notCounted: true,
      meters: [
        { deviceId: 'm1', name: 'Meter m1', minutes: 12 },
        { deviceId: 'm2', name: 'Meter m2', minutes: null },
      ],
    });
    expect(f.instances['setDetail']).toHaveBeenCalledWith(lineAlarm.id, {
      linkedAlarmId: record.id,
    });
    expect(f.instances['ack']).toHaveBeenCalledWith(
      record.id,
      expect.objectContaining({ by: 'system' }),
      null,
    );
    expect(notifiedDto.map((a) => a.id)).toEqual([lineAlarm.id]);
    // a later return updates the stored list
    f.now.t = T0 + 20 * MIN;
    f.device('m2', true);
    await f.host.flush();
    expect(f.instances['setDetail']).toHaveBeenLastCalledWith(
      record.id,
      expect.objectContaining({
        meters: [
          expect.objectContaining({ deviceId: 'm1', minutes: 12 }),
          expect.objectContaining({ deviceId: 'm2', minutes: 19 }),
        ],
      }),
    );
  });

  it.each(SITES)(
    'a restart in the middle of a fold keeps each meter time and releases one offline again%s',
    async (_, site) => {
      const ev = (id: string, t: number, kind: string, device: string) => ({
        id,
        time: new Date(t).toISOString(),
        kind,
        device_id: device,
        detail: {},
      });
      const healthRow = (id: string, dev: string) =>
        storedRow({
          id,
          kind: 'data_health',
          ruleId: systemRuleUuid('sys.data_health'),
          deviceId: dev,
          level: '',
          category: 'system_health',
          priority: 'medium',
          tagKey: null,
          direction: 'low',
          suppressed: true,
          detail: { ruleName: 'Data health below 90 % (1 h)' },
        });
      const { f } = await setup(['m1', 'm2'], {
        ...site(),
        activeRows: [
          healthRow('99999999-9999-4999-8999-999999999981', 'm1'),
          healthRow('99999999-9999-4999-8999-999999999982', 'm2'),
        ],
        lineEvents: [
          line('aaaaaaaa-0000-4000-8000-0000000000a1', T0 - 30 * MIN, ['m1', 'm2']),
          ev('aaaaaaaa-0000-4000-8000-0000000000a2', T0 - 18 * MIN, 'comm_restored', 'm1'),
          up('aaaaaaaa-0000-4000-8000-0000000000a3', T0 - 18 * MIN),
          ev('aaaaaaaa-0000-4000-8000-0000000000a4', T0 - 15 * MIN, 'comm_restored', 'm2'),
          ev('aaaaaaaa-0000-4000-8000-0000000000a5', T0 - 10 * MIN, 'comm_fail', 'm2'),
        ],
      });
      await f.host.flush();
      // m2 went offline again: its data-health alarm is visible; m1 stays folded
      expect(f.instances['setSuppressed']).toHaveBeenCalledWith(
        '99999999-9999-4999-8999-999999999982',
        false,
        expect.any(Date),
      );
      expect(f.instances['setSuppressed']).not.toHaveBeenCalledWith(
        '99999999-9999-4999-8999-999999999981',
        false,
        expect.any(Date),
      );
      (
        f.host as unknown as { health: { dataHealth: jest.Mock } }
      ).health.dataHealth.mockResolvedValue([{ deviceId: 'm1', pct: 40 }]);
      await f.host.runHealth(T0 + MIN);
      const record = f.host.engine.snapshots().find((x) => x.ruleId === 'sys.line_gap');
      expect(record?.extra?.['meters']).toEqual([
        { deviceId: 'm1', minutes: 12 },
        { deviceId: 'm2', minutes: 15 },
      ]);
    },
  );
});

describe('F-12b review: held messages, restarts and the live stream', () => {
  const MIN = 60_000;
  const COMM_ID = '99999999-9999-4999-8999-999999999971';
  const LINE_ID = '99999999-9999-4999-8999-999999999972';
  const GAP_ID = '99999999-9999-4999-8999-999999999973';
  const sysRow = (id: string, rule: string, deviceId: string, over: Record<string, unknown> = {}) =>
    storedRow({
      id,
      kind: 'system',
      ruleId: systemRuleUuid(rule),
      deviceId,
      level: '',
      category: 'system_health',
      tagKey: null,
      direction: 'none',
      detail: { ruleName: rule },
      ...over,
    });
  const commRow = () =>
    sysRow(COMM_ID, 'sys.comm_lost', 'm1', {
      kind: 'comm_loss',
      direction: 'lost',
      detail: { ruleName: 'Meter communication lost' },
    });
  const ev = (n: number, t: number, kind: string, device: string | null, detail: unknown = {}) => ({
    id: `aaaaaaaa-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`,
    time: new Date(t).toISOString(),
    kind,
    device_id: device,
    detail,
  });
  type F = Awaited<ReturnType<typeof make>>;
  const inner = (f: F) =>
    f.host as unknown as {
      live: { status: () => string };
      history: { eventsSince: jest.Mock };
      settings: { put: jest.Mock };
      onUpstream: (s: 'up' | 'down') => void;
    };
  const tickAt = async (f: F, t: number) => {
    f.now.t = t;
    await f.host.tick(t);
  };
  const lost = (f: F, ...meters: string[]) => {
    for (const m of meters) {
      f.device(m, true);
      f.device(m, false);
    }
  };
  const setup = async (extra: Parameters<typeof make>[0] = {}) => {
    const notifiedDto: AlarmV2Dto[] = [];
    const notifiedIncidents: string[] = [];
    const puts: [string, unknown][] = [];
    const f = await make({
      devices: ['m1', 'm2'],
      notifiedDto,
      notifiedIncidents,
      puts,
      ...extra,
    });
    const held = () =>
      puts.filter(([k]) => k === HELD_KEY).at(-1)?.[1] as {
        items: { id: string; due: number }[];
        incidents?: { meters: { id: string; due: number }[] }[];
      };
    return { f, notifiedDto, notifiedIncidents, puts, held };
  };

  it('a held message waits while the live stream is down and shortly after it is back', async () => {
    const { f, notifiedDto } = await setup({
      held: { items: [{ id: COMM_ID, due: T0 - 5 * MIN }] },
      activeRows: [commRow()],
    });
    inner(f).live.status = () => 'down';
    await tickAt(f, T0 + MIN);
    expect(notifiedDto).toHaveLength(0);
    inner(f).live.status = () => 'up';
    inner(f).onUpstream('up');
    await tickAt(f, T0 + MIN + 9_000);
    expect(notifiedDto).toHaveLength(0);
    await tickAt(f, T0 + MIN + 10_000);
    expect(notifiedDto.map((a) => a.id)).toEqual([COMM_ID]);
  });

  it('a dropped stream does not release the meters of a data-gap record', async () => {
    const { f } = await setup({
      noWait: true,
      lineEvents: [
        ev(1, T0 - 30 * MIN, 'line_down', null, { connection: 'gw1', devices: ['m1', 'm2'] }),
        ev(2, T0 - 18 * MIN, 'line_restored', null, { connection: 'gw1' }),
      ],
    });
    await f.host.ready;
    f.device('m1', true);
    f.device('m2', true);
    inner(f).live.status = () => 'down';
    f.device('m1', false);
    f.device('m2', false);
    inner(f).onUpstream('down');
    inner(f).live.status = () => 'up';
    inner(f).onUpstream('up');
    await tickAt(f, T0 + 5 * MIN);
    (
      f.host as unknown as { health: { dataHealth: jest.Mock } }
    ).health.dataHealth.mockResolvedValue([
      { deviceId: 'm1', pct: 40 },
      { deviceId: 'm2', pct: 40 },
    ]);
    await f.host.runHealth(T0 + 5 * MIN);
    expect(alarmFrames(f, 'data_health')).toHaveLength(0);
  });

  it('the held message follows its row to another id, and leaves the record once sent', async () => {
    const other = '99999999-9999-4999-8999-999999999974';
    const { f, notifiedDto, held } = await setup();
    f.instances['pickup']!.mockImplementation(async (i: { kind: string; id: string }) => ({
      kind: 'existing',
      alarm: { id: i.kind === 'comm_loss' ? other : i.id },
    }));
    lost(f, 'm1');
    await tickAt(f, T0 + 15_000);
    await f.host.flush();
    await tickAt(f, T0 + 75_000);
    await f.host.flush();
    expect(notifiedDto.map((a) => a.id)).toEqual([other]);
    expect(held()).toEqual({ items: [] });
  });

  it('a meter that joins an incident after its first one came back is announced', async () => {
    const { f, notifiedIncidents } = await setup();
    lost(f, 'm1');
    await tickAt(f, T0 + 15_000);
    f.now.t = T0 + 40_000;
    f.device('m1', true);
    await tickAt(f, T0 + 76_000);
    expect(notifiedIncidents).toHaveLength(0);
    lost(f, 'm2');
    await tickAt(f, T0 + 92_000);
    await tickAt(f, T0 + 92_000 + MIN);
    expect(notifiedIncidents).toHaveLength(1);
  });

  it('a held incident goes out when only the meter that joined it is still lost', async () => {
    const { f, notifiedIncidents } = await setup();
    lost(f, 'm1', 'm2');
    await tickAt(f, T0 + 15_000);
    f.now.t = T0 + 40_000;
    f.device('m1', true);
    await tickAt(f, T0 + 75_000);
    expect(notifiedIncidents).toHaveLength(1);
  });

  it('a held incident is kept over a restart', async () => {
    const first = await setup();
    lost(first.f, 'm1');
    await tickAt(first.f, T0 + 15_000);
    await first.f.host.flush();
    const value = first.held();
    expect(value.incidents).toHaveLength(1);
    const second = await setup({
      held: value as unknown as Record<string, unknown>,
      activeRows: [{ ...commRow(), id: value.items[0]!.id }],
    });
    await tickAt(second.f, T0 + 75_000);
    expect(second.notifiedIncidents).toHaveLength(1);
  });

  it('the held messages are read before the line events: a line found down cancels them', async () => {
    const { f, held } = await setup({
      held: { items: [{ id: COMM_ID, due: T0 + MIN }] },
      activeRows: [commRow()],
      lineEvents: [
        ev(1, T0 - MIN, 'line_down', null, { connection: 'gw1', devices: ['m1', 'm2'] }),
      ],
    });
    await f.host.flush();
    expect(held()).toEqual({ items: [] });
  });

  it('a stop waits for the held messages to be stored', async () => {
    const { f } = await setup();
    let stored = false;
    inner(f).settings.put.mockImplementation(async (_s: string, key: string) => {
      if (key !== HELD_KEY) return;
      await new Promise((r) => setTimeout(r, 30));
      stored = true;
    });
    lost(f, 'm1');
    await tickAt(f, T0 + 15_000);
    await f.host.onModuleDestroy();
    expect(stored).toBe(true);
  });

  it('the live poll asks for the meters losses and returns', async () => {
    const { f } = await setup();
    inner(f).history.eventsSince.mockClear();
    await f.host.pollEvents(f.now.t);
    expect(inner(f).history.eventsSince.mock.calls[0]![2]).toEqual(
      expect.arrayContaining(['comm_fail', 'comm_restored']),
    );
  });

  it('a partial read reported while the API was away is raised at the start', async () => {
    const { f } = await setup({
      lineEvents: [ev(1, T0 - MIN, 'partial_read', 'm1', { blocks: ['energy'] })],
    });
    expect(f.host.engine.snapshot('sys.partial_read|m1|on')?.state).toBe('active_unacked');
  });

  it('the stored link of an alarm is still there after a restart', async () => {
    const { f } = await setup({
      activeRows: [
        sysRow(LINE_ID, 'sys.line_down', 'gw1', {
          detail: { ruleName: 'Line or gateway down', linkedAlarmId: GAP_ID },
        }),
      ],
      lineEvents: [
        ev(1, T0 - MIN, 'line_down', null, { connection: 'gw1', devices: ['m1', 'm2'] }),
      ],
    });
    f.host.applyAck(LINE_ID, { by: 'x', actorId: null }, null);
    expect(alarmFrames(f).at(-1)?.alarm.detail['linkedAlarmId']).toBe(GAP_ID);
  });

  it('a meter that joins during the hold has its own 60 s before the incident goes out', async () => {
    const { f, notifiedIncidents } = await setup();
    lost(f, 'm1');
    await tickAt(f, T0 + 15_000);
    f.now.t = T0 + 30_000;
    f.device('m1', true);
    f.now.t = T0 + 44_000;
    lost(f, 'm2');
    await tickAt(f, T0 + 59_000);
    await tickAt(f, T0 + 75_000);
    expect(notifiedIncidents).toHaveLength(0);
    await tickAt(f, T0 + 119_000);
    expect(notifiedIncidents).toHaveLength(1);
  });

  it('just after the start a message that is already due waits for the meters status', async () => {
    const { f, notifiedDto } = await setup({
      held: { items: [{ id: COMM_ID, due: T0 - MIN }] },
      activeRows: [commRow()],
    });
    await tickAt(f, T0 + 9_000);
    expect(notifiedDto).toHaveLength(0);
    await tickAt(f, T0 + 10_000);
    expect(notifiedDto).toHaveLength(1);
  });

  it('a dropped stream does not become the start of a meter in the next record', async () => {
    const { f } = await setup();
    f.device('m1', true);
    f.device('m2', true);
    f.now.t = T0 + MIN;
    inner(f).live.status = () => 'down';
    f.device('m1', false);
    f.device('m2', false);
    inner(f).onUpstream('down');
    const poll = async (events: unknown[]) => {
      inner(f).history.eventsSince.mockResolvedValueOnce(events);
      await f.host.pollEvents(f.now.t);
    };
    f.now.t = T0 + 30 * MIN;
    await poll([
      ev(1, T0 + 30 * MIN, 'line_down', null, { connection: 'gw1', devices: ['m1', 'm2'] }),
    ]);
    f.now.t = T0 + 40 * MIN;
    await poll([
      ev(2, T0 + 40 * MIN, 'comm_restored', 'm1'),
      ev(3, T0 + 40 * MIN, 'line_restored', null, { connection: 'gw1' }),
    ]);
    (
      f.host as unknown as { health: { dataHealth: jest.Mock } }
    ).health.dataHealth.mockResolvedValue([{ deviceId: 'm1', pct: 40 }]);
    await f.host.runHealth(T0 + 41 * MIN);
    const record = f.host.engine.snapshots().find((x) => x.ruleId === 'sys.line_gap');
    expect(record?.extra?.['meters']).toContainEqual({ deviceId: 'm1', minutes: 10 });
  });

  describe('a closed incident takes no more meters', () => {
    type Held = {
      heldIncidents: Map<string, { dto: { id: string } }>;
      announceIncident: (c: unknown, dto: unknown) => void;
    };
    const close = (f: F) => {
      const h = f.host as unknown as Held;
      const [{ dto }] = [...h.heldIncidents.values()];
      h.announceIncident({ kind: 'incident', op: 'close', incident: dto }, dto);
    };
    const size = (f: F) => (f.host as unknown as Held).heldIncidents.size;
    const back = async () => {
      const s = await setup();
      lost(s.f, 'm1');
      await tickAt(s.f, T0 + 15_000);
      s.f.now.t = T0 + 30_000;
      s.f.device('m1', true);
      return s;
    };

    it('closed during the hold: dropped when its time comes with every meter back', async () => {
      const { f } = await back();
      close(f);
      expect(size(f)).toBe(1);
      await tickAt(f, T0 + 75_000);
      expect(size(f)).toBe(0);
    });

    it('closed after every meter came back in time: dropped at once', async () => {
      const { f } = await back();
      await tickAt(f, T0 + 75_000);
      expect(size(f)).toBe(1);
      close(f);
      expect(size(f)).toBe(0);
    });

    it('read back after a restart it counts as closed', async () => {
      const first = await setup();
      lost(first.f, 'm1');
      await tickAt(first.f, T0 + 15_000);
      await first.f.host.flush();
      const value = first.held();
      const second = await setup({
        held: value as unknown as Record<string, unknown>,
        activeRows: [{ ...commRow(), id: value.items[0]!.id }],
      });
      second.f.device('m1', true);
      await tickAt(second.f, T0 + 75_000);
      expect(size(second.f)).toBe(0);
    });
  });

  it('two outages of one line in one poll: the old record ends with its text, the new row has its own', async () => {
    const { f } = await setup();
    // rows as the repositories keep them: one open row per rule and source, a second pick-up renames it
    type Row = { id: string; ruleId: string; deviceId: string; open: boolean; name: unknown };
    const rows: Row[] = [];
    type In = { id: string; ruleId: string; deviceId: string; detail: Record<string, unknown> };
    f.instances['pickup']!.mockImplementation(async (i: In) => {
      const open = rows.find((r) => r.open && r.ruleId === i.ruleId && r.deviceId === i.deviceId);
      if (open) open.name = i.detail['ruleName'];
      else rows.push({ ...i, open: true, name: i.detail['ruleName'] });
      return { kind: open ? 'existing' : 'opened', alarm: { id: open?.id ?? i.id } };
    });
    f.instances['dropout']!.mockImplementation(async (id: string) => {
      const row = rows.find((r) => r.id === id);
      if (row) row.open = false;
      return null;
    });
    const poll = async (events: unknown[]) => {
      inner(f).history.eventsSince.mockResolvedValueOnce(events);
      await f.host.pollEvents(f.now.t);
      await f.host.flush();
    };
    const line = (n: number, t: number, kind: string) =>
      ev(n, t, kind, null, { connection: 'gw1', devices: ['m1', 'm2'] });
    f.now.t = T0 + MIN;
    await poll([line(1, T0 + MIN, 'line_down')]);
    f.now.t = T0 + 13 * MIN;
    await poll([line(2, T0 + 13 * MIN, 'line_restored')]);
    (
      f.host as unknown as { health: { dataHealth: jest.Mock } }
    ).health.dataHealth.mockResolvedValue([
      { deviceId: 'm1', pct: 40 },
      { deviceId: 'm2', pct: 40 },
    ]);
    await f.host.runHealth(T0 + 14 * MIN);
    await f.host.flush();
    f.now.t = T0 + 26 * MIN;
    await poll([line(3, T0 + 20 * MIN, 'line_down'), line(4, T0 + 25 * MIN, 'line_restored')]);
    const records = rows.filter((r) => r.ruleId === systemRuleUuid('sys.line_gap'));
    expect(records.map((r) => [r.open, r.name])).toEqual([
      [false, 'Data gap after line outage: 2 meters, 12 min'],
      [true, 'Data gap after line outage: 2 meters, 5 min'],
    ]);
  });

  it('writes the suppression of an alarm that joined a stored row on that row', async () => {
    const { f } = await setup();
    const stored = '33333333-3333-4333-8333-333333333333';
    const commRule = systemRuleUuid('sys.comm_lost');
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held = false;
    f.instances['pickup']!.mockImplementation(async (i: { id: string; ruleId: string }) => {
      if (held || i.ruleId !== commRule) return { kind: 'opened', alarm: { id: i.id } };
      held = true;
      await gate;
      return { kind: 'existing', alarm: { id: stored } };
    });
    lost(f, 'm1');
    await tickAt(f, T0 + 15_000);
    // the line is reported down while the meter's pick-up is still being written
    inner(f).history.eventsSince.mockResolvedValueOnce([
      ev(1, T0 + 16_000, 'line_down', null, { connection: 'gw1', devices: ['m1', 'm2'] }),
    ]);
    f.now.t = T0 + 16_000;
    await f.host.pollEvents(f.now.t);
    release();
    await f.host.flush();
    expect(f.instances['setSuppressed']!.mock.calls.map((c) => [c[0], c[1]])).toContainEqual([
      stored,
      true,
    ]);
  });

  it('writes the later meter times of a data-gap record on the stored row it joined', async () => {
    const { f } = await setup();
    const stored = '33333333-3333-4333-8333-333333333333';
    const gapRule = systemRuleUuid('sys.line_gap');
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    f.instances['pickup']!.mockImplementation(async (i: { id: string; ruleId: string }) => {
      if (i.ruleId !== gapRule) return { kind: 'opened', alarm: { id: i.id } };
      await gate;
      return { kind: 'existing', alarm: { id: stored } };
    });
    const poll = async (events: unknown[]) => {
      inner(f).history.eventsSince.mockResolvedValueOnce(events);
      await f.host.pollEvents(f.now.t);
    };
    const line = (n: number, t: number, kind: string) =>
      ev(n, t, kind, null, { connection: 'gw1', devices: ['m1', 'm2'] });
    f.now.t = T0 + MIN;
    await poll([line(1, T0 + MIN, 'line_down')]);
    f.now.t = T0 + 13 * MIN;
    await poll([line(2, T0 + 13 * MIN, 'line_restored')]);
    (
      f.host as unknown as { health: { dataHealth: jest.Mock } }
    ).health.dataHealth.mockResolvedValue([
      { deviceId: 'm1', pct: 40 },
      { deviceId: 'm2', pct: 40 },
    ]);
    await f.host.runHealth(T0 + 14 * MIN);
    // a meter is seen back while the record's pick-up is still being written
    f.now.t = T0 + 20 * MIN;
    f.device('m2', true);
    release();
    await f.host.flush();
    const lists = f.instances['setDetail']!.mock.calls.filter((c) => 'meters' in (c[1] as object));
    expect(lists.length).toBeGreaterThan(0);
    expect(lists.map((c) => c[0])).toEqual(lists.map(() => stored));
  });

  it('a catch-up never announces the data-gap record, whatever its priority', async () => {
    const notified: [string, string][] = [];
    const { f } = await setup({
      notified,
      heartbeat: T0 - MIN,
      history: () => [],
      pending: { windows: [], notify: [GAP_ID, LINE_ID] },
      activeRows: [
        sysRow(GAP_ID, 'sys.line_gap', 'gw1', { priority: 'high' }),
        sysRow(LINE_ID, 'sys.line_down', 'gw2', { priority: 'high' }),
      ],
      lineEvents: [
        ev(1, T0 - 20 * MIN, 'line_down', null, { connection: 'gw1', devices: ['m1', 'm2'] }),
        ev(2, T0 - 5 * MIN, 'line_restored', null, { connection: 'gw1' }),
        ev(3, T0 - 2 * MIN, 'line_down', null, { connection: 'gw2', devices: ['m1', 'm2'] }),
      ],
    });
    await f.host.flush();
    expect(notified.map((n) => n[1])).toContain(LINE_ID);
    expect(notified.map((n) => n[1])).not.toContain(GAP_ID);
  });
});

describe('an alarm that ends and starts again before its rows are written', () => {
  it('writes the drop-out on the row of the occurrence that ended', async () => {
    const f = await make();
    f.device('m1', true);
    f.feed('m1', 'v_an', 150);
    f.host.flushDeltas();
    await f.host.flush();
    // both changes before the queue runs
    f.feed('m1', 'v_an', 50);
    f.host.flushDeltas();
    f.now.t += 1000;
    f.feed('m1', 'v_an', 150);
    f.host.flushDeltas();
    await f.host.flush();
    const [first, second] = f.instances['pickup']!.mock.calls.map(
      (c) => c[0] as { id: string; ruleId: string },
    )
      .filter((i) => i.ruleId === RULE_ID)
      .map((i) => i.id);
    expect(second).not.toBe(first);
    expect(f.instances['dropout']!.mock.calls.map((c) => c[0])).toEqual([first]);
  });

  const twice = (f: Fixture, between: () => void = () => undefined) => {
    f.now.t += 1000;
    f.feed('m1', 'v_an', 50);
    f.host.flushDeltas();
    between();
    f.now.t += 1000;
    f.feed('m1', 'v_an', 150);
    f.host.flushDeltas();
  };
  const pickups = (f: Fixture) =>
    f.instances['pickup']!.mock.calls.map((c) => c[0] as { id: string; ruleId: string })
      .filter((i) => i.ruleId === RULE_ID)
      .map((i) => i.id);

  it('links each occurrence to the incident, not the newer one twice', async () => {
    const f = await make();
    f.device('m1', true);
    f.feed('m1', 'v_an', 150);
    f.host.flushDeltas();
    twice(f);
    await f.host.flush();
    const [first, second] = pickups(f);
    expect(second).not.toBe(first);
    expect(f.incidents['attach']!.mock.calls.map((c) => c[1])).toEqual([first, second]);
  });

  it('acknowledges nothing when the new pick-up joins the same row (the drop-out write failed)', async () => {
    const f = await make();
    const stored = '33333333-3333-4333-8333-333333333333';
    f.instances['pickup']!.mockImplementation(async (i: { id: string; ruleId: string }) =>
      i.ruleId === RULE_ID
        ? { kind: 'existing', alarm: { id: stored } }
        : { kind: 'opened', alarm: { id: i.id } },
    );
    // a constraint error: the write is given up at once, the row stays open
    f.instances['dropout']!.mockRejectedValue(
      Object.assign(new Error('refused'), { code: '23514' }),
    );
    jest.spyOn((f.host as any).log, 'warn').mockImplementation(() => undefined);
    jest.spyOn((f.host as any).log, 'error').mockImplementation(() => undefined);
    f.device('m1', true);
    f.feed('m1', 'v_an', 150);
    f.host.flushDeltas();
    twice(f);
    await f.host.flush();
    expect(pickups(f)).toHaveLength(2);
    // (the given-up write also raises and ends the "write failures" alarm: its own drop-out is not counted)
    const own = f.instances['dropout']!.mock.calls.filter((c) =>
      [stored, ...pickups(f)].includes(c[0]),
    );
    expect(own).toHaveLength(1);
    expect(f.instances['ack']).not.toHaveBeenCalled();
  });

  it('sends every queued write of an alarm that joined a stored row to that row, then forgets it', async () => {
    const f = await make();
    const stored = '33333333-3333-4333-8333-333333333333';
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held = false;
    f.instances['pickup']!.mockImplementation(async (i: { id: string; ruleId: string }) => {
      if (held || i.ruleId !== RULE_ID) return { kind: 'opened', alarm: { id: i.id } };
      held = true;
      await gate;
      return { kind: 'existing', alarm: { id: stored } };
    });
    f.device('m1', true);
    f.feed('m1', 'v_an', 150);
    f.host.flushDeltas();
    // its priority changed, then cleared and raised again while the first pick-up is still being written
    f.setRules([
      ruleRec(
        { priority: 'medium', revision: 4 },
        { priority: 'medium', levels: { hi: { setpoint: 100, priority: 'medium' } } },
      ),
    ]);
    await f.host.requestRebuild();
    f.feed('m1', 'v_an', 150);
    f.host.flushDeltas();
    twice(f);
    release();
    await f.host.flush();
    const [asked, refreshed, second] = pickups(f);
    expect(asked).not.toBe(stored);
    expect(refreshed).toBe(stored);
    expect(second).not.toBe(stored);
    expect(f.instances['dropout']!.mock.calls.map((c) => c[0])).toEqual([stored]);
    expect(f.instances['ack']!.mock.calls.map((c) => c[0])).toEqual([stored]);
    expect(f.incidents['attach']!.mock.calls.map((c) => c[1])).toEqual([stored, second]);
    expect((f.host as unknown as { storedAs: Map<string, string> }).storedAs.size).toBe(0);
  });
});

describe('N-42 held energy reading alarm', () => {
  const HELD = 'Energy reading held for review';
  const poll = async (f: Fixture) => {
    f.now.t += 30_000;
    await f.host.pollHeldReadings(f.now.t);
    await f.host.flush();
  };
  const moves = (f: Fixture) =>
    alarmFrames(f, 'system')
      .filter((x) => x.alarm.ruleName.startsWith(HELD))
      .map((x) => `${x.transition} ${x.alarm.deviceId} ${x.alarm.ruleName.slice(HELD.length)}`);

  /** What was stored for the held alarm (the engine also stores alarms of its own). */
  const stored = (f: Fixture) =>
    f.instances['pickup']!.mock.calls.map((c) => c[0] as Record<string, any>).filter((i) =>
      String(i['detail'].ruleName).startsWith(HELD),
    );
  const ended = (f: Fixture, id: unknown) =>
    f.instances['dropout']!.mock.calls.filter((c) => c[0] === id).length;

  it('two jumps on one meter are one Medium alarm; a second meter has its own', async () => {
    const jumps = new Map([['m1', 2]]);
    const notified: [string, string][] = [];
    const f = await make({ devices: ['m1', 'm2'], jumps, notified });
    await poll(f);
    await poll(f);
    expect(moves(f)).toEqual(['pickup m1 : 2 waiting']);
    expect(alarmFrames(f, 'system').at(-1)!.alarm).toMatchObject({ priority: 'medium' });
    jumps.set('m2', 1);
    await poll(f);
    expect(moves(f).slice(1)).toEqual(['pickup m2 : 1 waiting']);
    expect(notified).toEqual([]);
    await f.host.onModuleDestroy();
  });

  it('a review of one of two changes the number; the last review clears it; a new jump brings it back', async () => {
    const jumps = new Map([['m1', 2]]);
    const f = await make({ jumps });
    await poll(f);
    jumps.set('m1', 1);
    await poll(f);
    jumps.delete('m1');
    await poll(f);
    jumps.set('m1', 1); // also the case of a rejected reading that is held again after the recount
    await poll(f);
    expect(moves(f)).toEqual([
      'pickup m1 : 2 waiting',
      'update m1 : 1 waiting',
      'dropout m1 : 1 waiting',
      'pickup m1 : 1 waiting',
    ]);
    expect(stored(f)).toHaveLength(3); // raise, new text, raise again
    await f.host.onModuleDestroy();
  });

  it('acknowledged before the review: stays one alarm, and the last review ends it', async () => {
    const jumps = new Map([['m1', 1]]);
    const f = await make({ jumps });
    await poll(f);
    const key = 'sys.energy_held|m1|on';
    (f.host as any).handle(f.host.engine.ack(key, f.now.t + 500));
    jumps.set('m1', 2);
    await poll(f);
    expect(f.host.engine.snapshot(key)!.state).toBe('active_acked');
    jumps.delete('m1');
    await poll(f);
    expect(f.host.engine.snapshot(key)?.state ?? 'normal').toBe('normal');
    await f.host.onModuleDestroy();
  });

  it('stays out of messages even when its priority is set to High', async () => {
    const notified: [string, string][] = [];
    const f = await make({
      jumps: new Map([['m1', 1]]),
      notified,
      rules: [
        ruleRec(),
        { ...ruleRec(), isSystemOverride: true, name: 'sys.energy_held', priority: 'high' },
      ],
    });
    await poll(f);
    expect(alarmFrames(f, 'system').at(-1)!.alarm.priority).toBe('high');
    expect(notified).toEqual([]);
    await f.host.onModuleDestroy();
  });

  it.each([
    ['still waiting', 2, 'active'],
    ['more jumps arrived while the API was down', 3, 'active'],
    ['reviewed while the API was down', 0, 'cleared'],
  ])('restart, %s: no second alarm', async (_name, after, state) => {
    const first = await make({ jumps: new Map([['m1', 2]]) });
    await poll(first);
    const raised = stored(first)[0]!;
    await first.host.onModuleDestroy();
    const row = {
      ...raised,
      ackState: 'active_unacked',
      startedAt: raised['at'],
      lastPickupAt: raised['at'],
      clearedAt: null,
      lastValue: null,
      shelvedUntil: null,
      suppressed: false,
      chattering: false,
      extremeAt: null,
      acknowledgedAt: null,
      acknowledgedBy: null,
      ackNote: null,
    };
    const f = await make({
      activeRows: [row],
      jumps: new Map(after ? [['m1', after]] : []),
    });
    await poll(f);
    expect(moves(f).filter((m) => m.startsWith('pickup'))).toEqual([]);
    expect(ended(f, raised['id'])).toBe(state === 'cleared' ? 1 : 0);
    if (after === 3)
      expect(stored(f).at(-1)).toMatchObject({
        id: raised['id'],
        detail: { ruleName: `${HELD}: 3 waiting` },
      });
    else expect(stored(f)).toEqual([]);
    await f.host.onModuleDestroy();
  });

  it('a retired meter raises none, and its alarm is not renamed', async () => {
    const jumps = new Map([['m1', 1]]);
    const f = await make({ devices: ['m1', 'm2'], jumps });
    await poll(f);
    f.host.engine.setDisabledDevices(['m1', 'm2'], f.now.t);
    jumps.set('m1', 2);
    jumps.set('m2', 1);
    await poll(f);
    expect(moves(f)).toEqual(['pickup m1 : 1 waiting']);
    await f.host.onModuleDestroy();
  });

  it('a count that changed while the meter was retired is written when it is back', async () => {
    const jumps = new Map([['m1', 1]]);
    const f = await make({ jumps });
    await poll(f);
    f.host.engine.setDisabledDevices(['m1'], f.now.t);
    jumps.set('m1', 3);
    await poll(f);
    expect(moves(f)).toEqual(['pickup m1 : 1 waiting']);
    f.host.engine.setDisabledDevices([], f.now.t);
    await poll(f);
    expect(moves(f).at(-1)).toBe('update m1 : 3 waiting');
    await f.host.onModuleDestroy();
  });

  it('a list read while a catch-up starts is not applied', async () => {
    const f = await make({ jumps: new Map([['m1', 1]]) });
    const h = f.host as unknown as {
      catchingUp: boolean;
      heldReadings: { waitingByDevice: jest.Mock };
    };
    h.heldReadings.waitingByDevice.mockImplementationOnce(async () => {
      h.catchingUp = true;
      return new Map([['m1', 1]]);
    });
    await poll(f);
    expect(moves(f)).toEqual([]);
    h.catchingUp = false;
    await poll(f);
    expect(moves(f)).toEqual(['pickup m1 : 1 waiting']);
    await f.host.onModuleDestroy();
  });

  it('a failed list read changes nothing', async () => {
    const f = await make({ jumps: new Map([['m1', 1]]) });
    await poll(f);
    const h = f.host as unknown as { heldReadings: { waitingByDevice: jest.Mock } };
    h.heldReadings.waitingByDevice.mockRejectedValueOnce(new Error('connection lost'));
    await expect(poll(f)).rejects.toThrow('connection lost');
    await poll(f);
    expect(moves(f)).toEqual(['pickup m1 : 1 waiting']);
    await f.host.onModuleDestroy();
  });

  it('one read at a time: a second round does not read while the first is still out', async () => {
    const f = await make();
    const h = f.host as unknown as { heldReadings: { waitingByDevice: jest.Mock } };
    let answer!: (m: Map<string, number>) => void;
    h.heldReadings.waitingByDevice.mockReset();
    h.heldReadings.waitingByDevice.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    h.heldReadings.waitingByDevice.mockResolvedValue(new Map());
    const first = f.host.pollHeldReadings(f.now.t);
    await f.host.pollHeldReadings(f.now.t);
    expect(h.heldReadings.waitingByDevice).toHaveBeenCalledTimes(1);
    answer(new Map([['m1', 2]]));
    await first;
    await poll(f);
    expect(h.heldReadings.waitingByDevice).toHaveBeenCalledTimes(2);
    expect(moves(f)).toEqual(['pickup m1 : 2 waiting', 'dropout m1 : 2 waiting']);
    await f.host.onModuleDestroy();
  });

  it('a read with no answer is given up after 15 s; its late answer raises nothing', async () => {
    const f = await make();
    const h = f.host as unknown as { heldReadings: { waitingByDevice: jest.Mock } };
    let answer!: (m: Map<string, number>) => void;
    h.heldReadings.waitingByDevice.mockReset();
    h.heldReadings.waitingByDevice.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    h.heldReadings.waitingByDevice.mockResolvedValue(new Map());
    jest.useFakeTimers();
    try {
      let outcome = 'waiting';
      void f.host.pollHeldReadings(f.now.t).then(
        () => (outcome = 'applied'),
        (e: Error) => (outcome = e.message),
      );
      await jest.advanceTimersByTimeAsync(HELD_READ_TIMEOUT_MS);
      expect(outcome).toBe('the list of held readings did not answer');
    } finally {
      jest.useRealTimers();
    }
    await poll(f); // "none"
    answer(new Map([['m1', 2]]));
    await new Promise((r) => setImmediate(r));
    await f.host.flush();
    expect(h.heldReadings.waitingByDevice).toHaveBeenCalledTimes(2);
    expect(moves(f)).toEqual([]);
    await f.host.onModuleDestroy();
  });

  it('a held alarm on a catch-up record sends no message, also at High', async () => {
    const high = {
      ...ruleRec(),
      isSystemOverride: true,
      name: 'sys.energy_held',
      priority: 'high',
    };
    const first = await make({ jumps: new Map([['m1', 1]]), rules: [high] });
    await poll(first);
    const raised = stored(first)[0]!;
    await first.host.onModuleDestroy();
    const row = {
      ...raised,
      state: 'active',
      ackState: 'active_unacked',
      startedAt: raised['at'],
      lastPickupAt: raised['at'],
      clearedAt: null,
      lastValue: null,
      shelvedUntil: null,
      suppressed: false,
      chattering: false,
      extremeAt: null,
      acknowledgedAt: null,
      acknowledgedBy: null,
      ackNote: null,
    };
    const notified: [string, string][] = [];
    const f = await make({
      jumps: new Map([['m1', 1]]),
      rules: [high],
      activeRows: [row],
      notified,
      heartbeat: T0 - 10 * 60_000,
      history: () => [],
      pending: { windows: [], notify: [raised['id']] },
    });
    await f.host.flush();
    expect(f.host.engine.snapshot('sys.energy_held|m1|on')).toMatchObject({
      state: 'active_unacked',
      priority: 'high',
    });
    expect(f.pendingValue()).not.toHaveProperty('notify');
    expect(notified).toEqual([]);
    await f.host.onModuleDestroy();
  });

  it('the list is read on its own every 30 s', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      const f = await make({ jumps: new Map([['m1', 1]]), timers: true });
      await jest.advanceTimersByTimeAsync(EVENTS_MS - 1);
      expect(moves(f)).toEqual([]);
      await jest.advanceTimersByTimeAsync(1);
      expect(moves(f)).toEqual(['pickup m1 : 1 waiting']);
      const stopped = f.host.onModuleDestroy();
      await jest.advanceTimersByTimeAsync(5000);
      await stopped;
    } finally {
      jest.useRealTimers();
    }
  });

  it('after a restart the alarm has its text back before the list is read', async () => {
    const jumps = new Map([['m1', 2]]);
    const first = await make({ jumps });
    await poll(first);
    const raised = stored(first)[0]!;
    await first.host.onModuleDestroy();
    const row = {
      ...raised,
      state: 'active',
      ackState: 'active_unacked',
      startedAt: raised['at'],
      lastPickupAt: raised['at'],
      clearedAt: null,
      lastValue: null,
      shelvedUntil: null,
      suppressed: false,
      chattering: false,
      extremeAt: null,
      acknowledgedAt: null,
      acknowledgedBy: null,
      ackNote: null,
    };
    const f = await make({ jumps, activeRows: [row] });
    expect(f.host.engine.snapshot('sys.energy_held|m1|on')!.ruleName).toBe(`${HELD}: 2 waiting`);
    await poll(f);
    expect(moves(f)).toEqual([]); // same number: nothing is written or sent again
    await f.host.onModuleDestroy();
  });

  it('SQL Server has no guard: nothing is asked and nothing waits', async () => {
    const db = { query: jest.fn() };
    const held = new PgHeldReadings(db as never, { dbEngine: 'mssql' } as never);
    expect(await held.waitingByDevice()).toEqual(new Map());
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe('a level taken out of a user threshold rule', () => {
  it('ends the alarm of that level', async () => {
    const doc = (levels: object) => ({
      ...ruleRec(),
      id: '99999999-9999-4999-8999-999999999961',
      name: 'My volts',
      legacy: false,
      doc: {
        type: 'threshold',
        name: 'My volts',
        priority: 'medium',
        tagKey: 'v_an',
        levels,
        delayOnS: 0,
        delayOffS: 0,
      },
    });
    const hi = { hi: { setpoint: 250, priority: 'medium' } };
    const f = await make({
      rules: [doc({ ...hi, lo: { setpoint: 210, priority: 'medium' } })],
    });
    const open = () =>
      f.host.engine
        .snapshots()
        .filter((x) => x.ruleName === 'My volts' && x.state !== 'normal')
        .map((x) => `${x.level} ${x.state}`);
    f.feed('m1', 'v_an', 200);
    f.host.flushDeltas();
    expect(open()).toEqual(['lo active_unacked']);
    f.setRules([doc(hi)]);
    await f.host.requestRebuild();
    expect(open()).toEqual(['lo rtn_unacked']);
    await f.host.onModuleDestroy();
  });

  it('also for a derived rule with a warning and an alarm level', async () => {
    const doc = (levels: object) => ({
      ...ruleRec(),
      id: '99999999-9999-4999-8999-999999999962',
      name: 'My unbalance',
      legacy: false,
      doc: {
        type: 'derived_threshold',
        name: 'My unbalance',
        priority: 'medium',
        metric: 'i_unbalance',
        levels,
        delayOnS: 0,
        delayOffS: 0,
      },
    });
    const hihi = { hihi: { setpoint: 20, priority: 'high' } };
    const f = await make({ rules: [doc({ hi: { setpoint: 5, priority: 'medium' }, ...hihi })] });
    const open = () =>
      f.host.engine
        .snapshots()
        .filter((x) => x.ruleName === 'My unbalance' && x.state !== 'normal')
        .map((x) => `${x.level} ${x.state}`);
    f.feed('m1', 'i_a', 100);
    f.feed('m1', 'i_b', 100);
    f.feed('m1', 'i_c', 112);
    f.host.flushDeltas();
    expect(open()).toEqual(['hi active_unacked']);
    f.setRules([doc(hihi)]);
    await f.host.requestRebuild();
    expect(open()).toEqual(['hi rtn_unacked']);
    await f.host.onModuleDestroy();
  });
});

describe('F-11: the alarms of a replaced meter', () => {
  const ROW = '22222222-2222-4222-8222-222222222222';
  const link = (oldDeviceId = 'm1', newDeviceId = 'm9') => ({
    oldDeviceId,
    newDeviceId,
    undoneAt: null as Date | null,
  });
  /** A site with the meters m1 and m2; the arrays are what a test changes to switch off, save or undo. */
  const site = async (opts: Parameters<typeof make>[0] = {}) => {
    const retired: string[] = [...(opts.retired ?? [])];
    const links = opts.links ?? [];
    const f = await make({ devices: ['m1', 'm2'], ...opts, retired, links });
    const save = async () => {
      f.saved();
      await f.host.requestRebuild();
      await f.host.flush();
    };
    return { f, retired, links, save };
  };
  const calls = (f: Fixture, name: string) => f.instances[name]!.mock.calls;
  /** The engine's alarms of meters that are counted and shown. */
  const metersAlarms = (f: Fixture) =>
    f.host.engine
      .snapshots()
      .filter((x) => x.deviceId && x.state !== 'normal' && !x.suppressed)
      .map((x) => `${x.deviceId} ${x.state}`);
  const dropouts = (f: Fixture) => calls(f, 'dropout').map((c) => [c[0], c[3]]);
  const raisedId = (f: Fixture) =>
    (calls(f, 'pickup').find((c) => (c[0] as { ruleId: string }).ruleId === RULE_ID)![0] as any)
      .id as string;

  it('ends the hidden alarm when the replacement is saved, and leaves it unacknowledged', async () => {
    const { f, retired, links, save } = await site();
    await step(f, 'm1', 'v_an', 150);
    const id = raisedId(f);
    retired.push('m1'); // the collector no longer has it
    await save();
    expect(dropouts(f)).toEqual([]); // hidden, as before
    links.push(link());
    await save();
    expect(dropouts(f)).toEqual([[id, 'meter_replaced']]);
    expect(calls(f, 'setSuppressed').at(-1)!.slice(0, 2)).toEqual([id, false]);
    expect(calls(f, 'ack')).toEqual([]);
    expect(metersAlarms(f)).toEqual(['m1 rtn_unacked']);
    await f.host.onModuleDestroy();
  });

  it('a shelf ends with it', async () => {
    const { f, retired, links, save } = await site();
    await step(f, 'm1', 'v_an', 150);
    const id = raisedId(f);
    await f.host.applyShelve(id, { by: 'op', actorId: null }, 60, 'planned');
    retired.push('m1');
    links.push(link());
    await save();
    expect(calls(f, 'unshelve').map((c) => c[0])).toEqual([id]);
    expect(dropouts(f)).toEqual([[id, 'meter_replaced']]);
    await f.host.onModuleDestroy();
  });

  it('keeps the alarms of an old meter that is used again as a spare', async () => {
    const { f } = await site({ links: [link()] });
    await step(f, 'm1', 'v_an', 150);
    expect(dropouts(f)).toEqual([]);
    expect(f.host.engine.counts()).toMatchObject({ high: 1 });
    await f.host.onModuleDestroy();
  });

  it('a retired meter without a replacement stays as before: hidden, not ended', async () => {
    const { f, retired, save } = await site({ links: [link('m2')] });
    await step(f, 'm1', 'v_an', 150);
    retired.push('m1');
    await save();
    expect(dropouts(f)).toEqual([]);
    expect(f.host.engine.counts()).toMatchObject({ high: 0 });
    await f.host.onModuleDestroy();
  });

  it('undo reopens nothing', async () => {
    const { f, retired, links, save } = await site();
    await step(f, 'm1', 'v_an', 150);
    retired.push('m1');
    links.push(link());
    await save();
    const before = calls(f, 'pickup').length;
    links[0]!.undoneAt = new Date(T0);
    await save();
    expect(calls(f, 'pickup')).toHaveLength(before);
    expect(dropouts(f)).toHaveLength(1);
    await f.host.onModuleDestroy();
  });

  it('ends every replaced meter of a chain', async () => {
    const { f, retired, links, save } = await site({ devices: ['m1', 'm2', 'm3'] });
    await step(f, 'm1', 'v_an', 150);
    await step(f, 'm2', 'v_an', 150);
    retired.push('m1', 'm2');
    links.push(link('m1', 'm2'), link('m2', 'm3'));
    await save();
    expect(dropouts(f).map((d) => d[1])).toEqual(['meter_replaced', 'meter_replaced']);
    await f.host.onModuleDestroy();
  });

  it('with the database away the end waits in the queue', async () => {
    const { f, retired, links } = await site();
    await step(f, 'm1', 'v_an', 150);
    let down = true;
    f.instances['dropout']!.mockImplementation(async () => {
      if (down) throw Object.assign(new Error('gone'), { code: 'ECONNREFUSED' });
      return null;
    });
    jest.spyOn((f.host as any).log, 'warn').mockImplementation(() => undefined);
    retired.push('m1');
    links.push(link());
    f.saved();
    await f.host.requestRebuild();
    expect(f.host.queued()).toBeGreaterThan(0);
    down = false;
    await f.host.flush();
    expect(f.host.queued()).toBe(0);
    expect(f.host.deadLettered()).toBe(0);
    await f.host.onModuleDestroy();
  });

  describe('after a restart', () => {
    const active = (over: Record<string, unknown> = {}) =>
      storedRow({ deviceId: 'm1', suppressed: true, ...over });
    const restart = (row: unknown, opts: Parameters<typeof make>[0] = {}) =>
      site({ retired: ['m1'], links: [link()], activeRows: [row], ...opts }).then(async (x) => {
        await x.f.host.flush();
        return x.f;
      });

    it('ends a stored alarm of the meter and leaves it to be acknowledged', async () => {
      const f = await restart(active());
      expect(dropouts(f)).toEqual([[ROW, 'meter_replaced']]);
      expect(calls(f, 'ack')).toEqual([]);
      expect(metersAlarms(f)).toEqual(['m1 rtn_unacked']);
      await f.host.onModuleDestroy();
    });

    it('with time to replay: ends it once, and the replay raises nothing for the meter', async () => {
      const M = 60_000;
      const f = await restart(active({ suppressed: false, startedAt: new Date(T0 - 20 * M) }), {
        heartbeat: T0 - 10 * M,
        history: (from, to) =>
          [9, 8, 7, 6, 5, 4, 3, 2, 1]
            .map((m) => ({
              bucketMs: T0 - m * M,
              deviceId: 'm1',
              tagKey: 'v_an',
              avg: 150,
              quality: 0,
            }))
            .filter((r) => r.bucketMs >= from && r.bucketMs < to),
      });
      expect(dropouts(f)).toEqual([[ROW, 'meter_replaced']]);
      expect(calls(f, 'pickup').filter((c) => (c[0] as any).deviceId === 'm1')).toEqual([]);
      expect(calls(f, 'ack')).toEqual([]);
      expect(metersAlarms(f)).toEqual(['m1 rtn_unacked']);
      await f.host.onModuleDestroy();
    });

    it('also when its rule no longer exists', async () => {
      const f = await restart(active({ ruleId: '33333333-3333-4333-8333-333333333333' }));
      expect(dropouts(f)).toEqual([[ROW, 'meter_replaced']]);
      expect(calls(f, 'setSuppressed').map((c) => [c[0], c[1]])).toEqual([[ROW, false]]);
      expect(calls(f, 'ack')).toEqual([]);
      await f.host.onModuleDestroy();
    });

    it('keeps an unacknowledged ended alarm as it is', async () => {
      const f = await restart(
        active({ state: 'cleared', ackState: 'rtn_unacked', clearedAt: new Date(T0 - 60_000) }),
      );
      expect(dropouts(f)).toEqual([]);
      expect(calls(f, 'ack')).toEqual([]);
      expect(metersAlarms(f)).toEqual(['m1 rtn_unacked']);
      await f.host.onModuleDestroy();
    });

    it('without the replacement closes it as before', async () => {
      const f = await restart(active(), { links: [] });
      expect(dropouts(f)).toEqual([[ROW, 'rule_removed']]);
      expect(calls(f, 'ack')).toHaveLength(1);
      await f.host.onModuleDestroy();
    });
  });

  describe('a hidden alarm of the old meter', () => {
    const OLDER = '55555555-5555-4555-8555-555555555555';
    const ended = (over: Record<string, unknown> = {}) =>
      storedRow({
        deviceId: 'm1',
        state: 'cleared',
        ackState: 'rtn_unacked',
        clearedAt: new Date(T0 - 30_000),
        suppressed: true,
        ...over,
      });
    /** The stored list as the database filters it: the `unacked` view leaves hidden rows out. */
    const listOf = (rows: ReturnType<typeof ended>[]) => (filter: unknown) => {
      const q = filter as { view: string; shelved?: string; deviceIds?: string[] };
      return rows.filter(
        (r) =>
          (q.view === 'all' || !r.suppressed) &&
          (q.shelved === 'include' || !r.shelvedUntil) &&
          (!q.deviceIds || q.deviceIds.includes(r.deviceId as string)),
      );
    };
    const shown = (f: Fixture) =>
      calls(f, 'setSuppressed')
        .filter((c) => c[1] === false)
        .map((c) => c[0]);
    const older = (over: Record<string, unknown> = {}) =>
      ended({
        id: OLDER,
        startedAt: new Date(T0 - 3_600_000),
        lastPickupAt: new Date(T0 - 3_600_000),
        ...over,
      });
    const RULES: [string, string][] = [
      ['its rule exists', RULE_ID],
      ['its rule is gone', '33333333-3333-4333-8333-333333333333'],
    ];

    it.each(RULES)(
      'comes back to be acknowledged at a start with the link (%s)',
      async (_, rid) => {
        const { f } = await site({
          retired: ['m1'],
          links: [link()],
          listRows: listOf([ended({ ruleId: rid }), older({ ruleId: rid })]),
        });
        await f.host.flush();
        expect(shown(f).sort()).toEqual([ROW, OLDER].sort());
        expect(calls(f, 'ack')).toEqual([]);
        expect(dropouts(f)).toEqual([]);
        await f.host.onModuleDestroy();
      },
    );

    it.each(RULES)('comes back when the link is saved after the restart (%s)', async (_, rid) => {
      const { f, links, save } = await site({
        retired: ['m1'],
        listRows: listOf([ended({ ruleId: rid }), older({ ruleId: rid })]),
      });
      await f.host.flush();
      expect(shown(f)).toEqual([]);
      links.push(link());
      await save();
      expect([...new Set(shown(f))].sort()).toEqual([ROW, OLDER].sort());
      expect(calls(f, 'ack')).toEqual([]);
      if (rid === RULE_ID) expect(metersAlarms(f)).toEqual(['m1 rtn_unacked']);
      await save();
      expect(dropouts(f)).toEqual([]);
      await f.host.onModuleDestroy();
    });

    it('stays hidden for a switched-off meter without a link, as before', async () => {
      const { f, save } = await site({
        retired: ['m1'],
        links: [link('m2')],
        listRows: listOf([ended()]),
      });
      await save();
      expect(shown(f)).toEqual([]);
      expect(f.host.engine.snapshots().filter((x) => x.deviceId === 'm1')).toEqual([]);
      await f.host.onModuleDestroy();
    });

    /** One save, one rule rebuild: a second one would repair what the first left undone. */
    const saveOnce = async (f: Fixture) => {
      const rebuilds = jest.spyOn(f.host as any, 'rebuild');
      f.saved();
      await (f.host as any).rebuildP;
      await f.host.flush();
      expect(rebuilds).toHaveBeenCalledTimes(1);
    };
    /** The row the engine's alarm of the old meter is written to. */
    const heldRow = (f: Fixture) => (f.host as any).meta.get(`${RULE_ID}|m1|hi`)?.id as string;
    /** The meter is off, the link is not saved yet. */
    const offAndStarted = async (rows: ReturnType<typeof ended>[]) => {
      const x = await site({ retired: ['m1'], listRows: listOf(rows) });
      await x.f.host.flush();
      return x;
    };

    it('of two rows of one rule and level the newer one is taken over', async () => {
      const { f, links } = await offAndStarted([ended(), older()]);
      links.push(link());
      await saveOnce(f);
      expect(heldRow(f)).toBe(ROW);
      expect(shown(f).sort()).toEqual([ROW, OLDER].sort());
      await f.host.onModuleDestroy();
    });

    it('an older row does not replace the alarm the engine already holds', async () => {
      const rows: ReturnType<typeof ended>[] = [];
      const { f, retired, links, save } = await site({ listRows: listOf(rows) });
      await step(f, 'm1', 'v_an', 150);
      const id = raisedId(f);
      retired.push('m1');
      await save();
      rows.push(older());
      links.push(link());
      await saveOnce(f);
      expect(heldRow(f)).toBe(id);
      expect(shown(f)).toContain(OLDER);
      await f.host.onModuleDestroy();
    });

    it('a shelved one comes back too', async () => {
      const { f, links } = await offAndStarted([ended({ shelvedUntil: new Date(T0 + 3_600_000) })]);
      links.push(link());
      await saveOnce(f);
      expect(shown(f)).toContain(ROW);
      expect(metersAlarms(f)).toEqual(['m1 rtn_unacked']);
      await f.host.onModuleDestroy();
    });

    it('one still marked active is ended by the save that brings it back', async () => {
      const { f, links } = await offAndStarted([
        ended({ state: 'active', ackState: 'active_unacked', clearedAt: null }),
      ]);
      links.push(link());
      await saveOnce(f);
      expect(dropouts(f)).toEqual([[ROW, 'meter_replaced']]);
      expect(calls(f, 'ack')).toEqual([]);
      await f.host.onModuleDestroy();
    });

    it('a hidden held reading is not brought back with them', async () => {
      const held = ended({
        id: OLDER,
        kind: 'system',
        ruleId: systemRuleUuid('sys.energy_held'),
        level: '',
        tagKey: null,
        detail: { ruleName: 'Energy reading held for review: 1 waiting' },
      });
      const { f, links } = await offAndStarted([ended(), held]);
      links.push(link());
      await saveOnce(f);
      expect(shown(f)).toEqual([ROW]);
      await f.host.onModuleDestroy();
    });

    it('an older one still marked active is ended, not acknowledged as a duplicate', async () => {
      const { f } = await site({
        retired: ['m1'],
        links: [link()],
        activeRows: [
          storedRow({ deviceId: 'm1', suppressed: true }),
          storedRow({
            id: OLDER,
            deviceId: 'm1',
            suppressed: true,
            lastPickupAt: new Date(T0 - 3_600_000),
          }),
        ],
      });
      await f.host.flush();
      expect(dropouts(f).sort()).toEqual(
        [
          [ROW, 'meter_replaced'],
          [OLDER, 'meter_replaced'],
        ].sort(),
      );
      expect(calls(f, 'ack')).toEqual([]);
      await f.host.onModuleDestroy();
    });
  });

  describe('rows the engine cannot take over', () => {
    const GONE = '33333333-3333-4333-8333-333333333333';
    const restart = async (row: Record<string, unknown>, rules?: unknown[]) => {
      const { f } = await site({
        retired: ['m1'],
        links: [link()],
        activeRows: [row],
        ...(rules ? { rules } : {}),
      });
      await f.host.flush();
      return f;
    };

    it('ends a shelf', async () => {
      const f = await restart(storedRow({ ruleId: GONE, shelvedUntil: new Date(T0 + 3_600_000) }));
      expect(calls(f, 'unshelve').map((c) => c[0])).toEqual([ROW]);
      await f.host.onModuleDestroy();
    });

    it('leaves a held reading alone', async () => {
      const f = await restart(
        storedRow({
          kind: 'system',
          ruleId: systemRuleUuid('sys.energy_held'),
          level: '',
          tagKey: null,
          detail: { ruleName: 'Energy reading held for review: 1 waiting' },
        }),
      );
      expect(dropouts(f)).toEqual([]);
      expect(calls(f, 'ack')).toEqual([]);
      await f.host.onModuleDestroy();
    });

    it('the duplicate of a held reading is closed as before', async () => {
      const held = (id: string, ago: number) =>
        storedRow({
          id,
          kind: 'system',
          ruleId: systemRuleUuid('sys.energy_held'),
          level: '',
          tagKey: null,
          lastPickupAt: new Date(T0 - ago),
          detail: { ruleName: 'Energy reading held for review: 1 waiting' },
        });
      const OLD = '55555555-5555-4555-8555-555555555555';
      const { f } = await site({
        retired: ['m1'],
        links: [link()],
        activeRows: [held(ROW, 60_000), held(OLD, 3_600_000)],
      });
      await f.host.flush();
      expect(dropouts(f)).toEqual([[OLD, 'startup_close']]);
      expect(calls(f, 'ack').map((c) => c[0])).toEqual([OLD]);
      await f.host.onModuleDestroy();
    });

    it('a row from before levels is ended without a system acknowledgement', async () => {
      const f = await restart(storedRow({ level: '' }));
      expect(dropouts(f)).toEqual([[ROW, 'meter_replaced']]);
      expect(calls(f, 'ack')).toEqual([]);
      await f.host.onModuleDestroy();
    });
  });

  it('the meters are marked replaced before the rules change', async () => {
    const { f, retired, links, save } = await site();
    await step(f, 'm1', 'v_an', 150);
    const order: string[] = [];
    const reconcile: unknown[] = [];
    for (const name of ['setReplacedDevices', 'setRules'] as const) {
      const real = (f.host.engine[name] as (...a: unknown[]) => unknown).bind(f.host.engine);
      jest.spyOn(f.host.engine, name).mockImplementation((...a: unknown[]) => {
        order.push(name);
        if (name === 'setReplacedDevices') reconcile.push(a[2]);
        return real(...a) as never;
      });
    }
    retired.push('m1');
    links.push(link());
    f.setRules([]); // the rule goes with the meter
    await save();
    expect(order.slice(0, 2)).toEqual(['setReplacedDevices', 'setRules']);
    // left to `setRules`: on its own it would reconcile with the old rules
    expect(reconcile[0]).toBe(false);
    // the removed rule's own drop-out changes nothing in the database: the row is no longer active by then
    expect(dropouts(f).find((d) => d[0] === raisedId(f))![1]).toBe('meter_replaced');
    await f.host.onModuleDestroy();
  });

  it('saved while a replay runs: the alarm the replay leaves on is ended after it', async () => {
    const M = 60_000;
    const retired: string[] = [];
    const links: ReturnType<typeof link>[] = [];
    const on: { saved?: () => void } = {};
    const f = await make({
      devices: ['m1', 'm2'],
      retired,
      links,
      heartbeat: T0 - 10 * M,
      noWait: true,
      history: (from, to) => {
        if (retired.length === 0) {
          retired.push('m1');
          links.push(link());
          on.saved?.();
        }
        return [9, 8, 7, 6, 5, 4, 3, 2, 1]
          .map((m) => ({
            bucketMs: T0 - m * M,
            deviceId: 'm1',
            tagKey: 'v_an',
            avg: 150,
            quality: 0,
          }))
          .filter((r) => r.bucketMs >= from && r.bucketMs < to);
      },
    });
    on.saved = f.saved;
    f.instances['storeCleared'] = jest.fn(async () => undefined);
    await f.host.ready;
    await f.host.requestRebuild();
    await f.host.flush();
    expect(retired).toEqual(['m1']);
    expect(dropouts(f).map((d) => d[1])).toEqual(['meter_replaced']);
    await f.host.onModuleDestroy();
  });

  it('shows a waiting held reading of the replaced meter, and clears it after the review', async () => {
    const jumps = new Map([['m1', 1]]);
    const { f } = await site({ retired: ['m1'], links: [link()], jumps });
    const poll = async () => {
      await f.host.pollHeldReadings(f.now.t);
      await f.host.flush();
    };
    await poll();
    const held = () =>
      calls(f, 'pickup').filter((c) => (c[0] as { deviceId: string }).deviceId === 'm1');
    expect(held()).toHaveLength(1);
    jumps.delete('m1');
    await poll();
    expect(dropouts(f)).toHaveLength(1);
    expect(dropouts(f)[0]![1]).toBeUndefined();
    await f.host.onModuleDestroy();
  });
});
