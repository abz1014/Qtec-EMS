/**
 * Alarm engine host bench (B1.10), no database: the real host, engine and rule mapping with in-memory repositories.
 * 200 devices x 30 tags at 1 Hz (6000 values per second) against 500 rules; reports the time the host needs per
 * simulated second (value delivery, engine ingest, tick, frames) and the heap.
 * Run from apps/api: npx ts-node --transpile-only test/perf.ts --alarm-host
 */
import { AlarmEngineService } from '../src/alarms/alarm-engine.service';
import { ScopeResolver } from '../src/alarms/scope-resolver';

const DEVICES = 200;
const TAGS = 30;
const RULES = 500;
const SECONDS = 120;

const stats = (times: number[]) => {
  const s = [...times].sort((a, b) => a - b);
  const p = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
  return { n: s.length, p50: p(0.5), p95: p(0.95), p99: p(0.99), max: s[s.length - 1]! };
};
const fmt = (n: number) => n.toFixed(2);

export async function alarmHostBench(): Promise<void> {
  const devIds = Array.from({ length: DEVICES }, (_, i) => `d${i}`);
  const rules = Array.from({ length: RULES }, (_, i) => {
    const wide = i < 50; // 50 rules cover every meter, the rest four meters each
    const scope = wide
      ? { kind: 'all' }
      : { kind: 'devices', ids: [0, 1, 2, 3].map((k) => devIds[(i * 7 + k) % DEVICES]) };
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    return {
      id,
      siteId: 's1',
      name: `Rule ${i}`,
      kind: 'threshold',
      category: 'power_quality',
      enabled: true,
      priority: i % 3 === 0 ? 'high' : 'medium',
      scopeNodeId: null,
      params: {},
      raiseDelayS: 2,
      clearDelayS: 2,
      legacy: false,
      isSystemOverride: false,
      revision: 1,
      doc: {
        schemaVersion: 1,
        id,
        type: 'threshold',
        name: `Rule ${i}`,
        enabled: true,
        priority: i % 3 === 0 ? 'high' : 'medium',
        scope,
        delayOnS: 2,
        delayOffS: 2,
        tagKey: `t${i % TAGS}`,
        levels: {
          hi: { setpoint: 110, priority: 'medium' },
          hihi: { setpoint: 125, priority: 'high' },
        },
        deadband: { abs: 2 },
      },
    };
  });

  let published = 0;
  let writes = 0;
  const ok = async () => {
    writes++;
    return null;
  };
  const instances = new Proxy(
    {
      pickup: async (i: { id: string }) => {
        writes++;
        return { kind: 'opened', alarm: { id: i.id } };
      },
      listActive: async () => [],
      occurrenceCounts: async () => new Map(),
      list: async () => ({ items: [], next: null }),
    } as Record<string, unknown>,
    { get: (t, k: string) => t[k] ?? ok },
  );
  const hierarchyRepo = {
    listSiteIds: async () => ['s1'],
    getCurrent: async () => ({ revision: 1, nodes: [] }),
    listSiteDevices: async () => devIds.map((id) => ({ id, name: id, enabled: true })),
  };
  let listener:
    { onValue: (d: string, k: string, v: { v: number; q: number; t: string }) => void } | undefined;
  const live = {
    addListener: (l: typeof listener) => ((listener = l), () => undefined),
    publish: () => void published++,
    setAlarmCountsProvider: () => undefined,
    status: () => 'up',
    snapshot: () => ({ devices: [] }),
  };
  const resolver = new ScopeResolver(
    hierarchyRepo as never,
    { onSaved: () => () => undefined } as never,
  );
  const host = new AlarmEngineService(
    { alarmEvalMs: 0 } as never,
    { list: async () => rules, create: async () => null } as never,
    instances as never,
    {
      listOpen: async () => [],
      close: ok,
      create: ok,
      attach: ok,
    } as never,
    { get: async () => ({ v: 1 }), put: ok } as never,
    { get: async (k: string) => (k === 'incident_window_s' ? 120 : 300) } as never,
    resolver,
    { listTags: async () => [], eventsSince: async () => [] } as never,
    { dataHealth: async () => [] } as never,
    live as never,
  );
  let now = Date.now();
  host.now = () => now;
  resolver.onModuleInit();
  host.onModuleInit();
  let t0 = process.hrtime.bigint();
  await host.ready;
  const startupMs = Number(process.hrtime.bigint() - t0) / 1e6;

  const value = (d: number, k: number, s: number): number => {
    // a slow wave around 100 with a few meters drifting above the thresholds now and then
    const base = 100 + 8 * Math.sin((s + d * 3 + k) / 17);
    return d % 25 === 0 && s % 40 > 20 ? base + 20 : base;
  };

  const perSecond: number[] = [];
  const ingestOnly: number[] = [];
  const tickOnly: number[] = [];
  global.gc?.();
  const heap0 = process.memoryUsage().heapUsed;
  for (let s = 0; s < SECONDS; s++) {
    now += 1000;
    const iso = new Date(now).toISOString();
    t0 = process.hrtime.bigint();
    for (let d = 0; d < DEVICES; d++) {
      for (let k = 0; k < TAGS; k++) {
        listener!.onValue(`d${d}`, `t${k}`, { v: value(d, k, s), q: 0, t: iso });
      }
    }
    host.flushDeltas();
    const t1 = process.hrtime.bigint();
    await host.tick(now);
    const t2 = process.hrtime.bigint();
    ingestOnly.push(Number(t1 - t0) / 1e6);
    tickOnly.push(Number(t2 - t1) / 1e6);
    perSecond.push(Number(t2 - t0) / 1e6);
  }
  await host.flush(10_000);
  global.gc?.();
  const heap1 = process.memoryUsage().heapUsed;
  const active = host.engine
    .snapshots()
    .filter((a) => a.state === 'active_unacked' || a.state === 'active_acked').length;
  const total = stats(perSecond);
  const ing = stats(ingestOnly);
  const tk = stats(tickOnly);
  console.log(
    `alarm engine host: ${DEVICES} devices x ${TAGS} tags at 1 Hz (${DEVICES * TAGS} values/s), ${RULES} rules, ${SECONDS} s simulated`,
  );
  console.log(`start-up (rule build + restore): ${fmt(startupMs)} ms`);
  console.log(
    `per simulated second, ingest + tick (ms): p50 ${fmt(total.p50)}  p95 ${fmt(total.p95)}  p99 ${fmt(total.p99)}  max ${fmt(total.max)}`,
  );
  console.log(
    `  ingest (deliver + engine.ingest): p50 ${fmt(ing.p50)}  p95 ${fmt(ing.p95)}  max ${fmt(ing.max)}`,
  );
  console.log(`  tick: p50 ${fmt(tk.p50)}  p95 ${fmt(tk.p95)}  max ${fmt(tk.max)}`);
  console.log(
    `frames published: ${published}, repository writes: ${writes}, alarms active at the end: ${active}`,
  );
  console.log(
    `heap delta: ${((heap1 - heap0) / 1048576).toFixed(1)} MB${global.gc ? '' : ' (run node with --expose-gc for a stable figure)'}`,
  );
  console.log(
    `budget: p95 per second under 250 ms (one core share of a 1 s cadence): ${total.p95 < 250 ? 'PASS' : 'FAIL'}`,
  );
  host.onModuleDestroy();
}
