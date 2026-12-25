import {
  BUCKET_MS,
  CATCHUP_CAP_MS,
  partitionRules,
  planWindow,
  readPairs,
  replayWindow,
  wholeMinutes,
  type BucketRow,
} from './catchup';
import { AlarmEngineCore } from './engine';
import type { DeviceInfo, EngineOutput, EngineRule, InstanceSnapshot } from './state';
import { S, T0, d, engineWith, hiRule, rule, transitions, upserts } from './testkit';

const M = BUCKET_MS;
/** A whole minute well inside the test day. */
const B0 = Math.floor(T0 / M) * M;
const min = (n: number) => B0 + n * M;

describe('planWindow', () => {
  it('has nothing to do without a sign of life, or without a whole minute in the gap', () => {
    expect(planWindow(null, min(10))).toBeNull();
    expect(planWindow(min(10) + 5000, min(10))).toBeNull();
    // stopped at 10:00:20, back at 10:00:50: the only bucket is the one the stop happened in
    expect(planWindow(min(0) + 20_000, min(0) + 50_000)).toBeNull();
    expect(planWindow(Number.NaN, min(3))).toBeNull();
  });

  it('starts at the first whole minute after the last sign of life and ends at the start of the current minute', () => {
    const w = planWindow(min(2) + 30_000, min(10) + 12_000)!;
    expect(w).toEqual({
      fromMs: min(3),
      toMs: min(10),
      gapMs: 8 * M - 18_000,
      truncated: false,
    });
  });

  it('a sign of life exactly on a minute keeps that minute', () => {
    expect(planWindow(min(2), min(5) + 1)!.fromMs).toBe(min(2));
  });

  it('cuts an outage longer than the cap to its newest part and says so', () => {
    const w = planWindow(min(0), min(0) + 3 * 24 * 3600_000 + 7000)!;
    expect(w.toMs - w.fromMs).toBe(CATCHUP_CAP_MS);
    expect(w.toMs).toBe(min(0) + 3 * 24 * 3600_000);
    expect(w.truncated).toBe(true);
  });

  it('an outage of exactly the cap is not truncated', () => {
    const w = planWindow(min(0), min(0) + CATCHUP_CAP_MS)!;
    expect(w.truncated).toBe(false);
    expect(w.fromMs).toBe(min(0));
  });

  it('honours another cap', () => {
    const w = planWindow(min(0), min(100), 10 * M)!;
    expect([w.fromMs, w.toMs, w.truncated]).toEqual([min(90), min(100), true]);
  });
});

describe('partitionRules and readPairs', () => {
  it('replays value rules and lists the others, by type, ignoring disabled ones', () => {
    const rules = [
      hiRule(),
      rule('demand_mdi', { id: 'd', deviceIds: ['m1'], sumDeviceIds: ['m1', 'm2'] }),
      rule('pf_min', { id: 'pf', min: 0.9, lagOnly: false }),
      rule('derived_threshold', { id: 'dv', metric: 'v_unbalance', levels: {} }),
      rule('rate_of_change', {
        id: 'roc',
        tagKey: 'v_an',
        delta: 1,
        windowS: 60,
        direction: 'both',
      }),
      rule('stale', { id: 'st', tagKey: '*', maxAgeS: 60 }),
      rule('comm_loss', { id: 'cl' }),
      rule('data_health', { id: 'dh', minPct: 90, windowMin: 5 }),
      rule('counter_reset', { id: 'cr' }),
      rule('system', { id: 'sy', check: 'upstream_down' }),
      hiRule({ id: 'off', enabled: false }),
    ];
    const p = partitionRules(rules);
    expect(p.replayable.map((r) => r.id)).toEqual(['hi', 'd', 'dv']);
    expect(Object.fromEntries(p.skipped)).toEqual({
      pf_min: 1,
      rate_of_change: 1,
      stale: 1,
      comm_loss: 1,
      data_health: 1,
      counter_reset: 1,
      system: 1,
    });
    const pairs = readPairs(p.replayable).map((x) => `${x.deviceId}|${x.tagKey}`);
    expect(pairs).toEqual(
      expect.arrayContaining([
        'm1|v_an',
        'm1|p_dmd_present',
        'm2|p_dmd_present',
        'm1|v_bn',
        'm1|v_cn',
      ]),
    );
    expect(new Set(pairs).size).toBe(pairs.length);
    expect(pairs.some((x) => x.includes('@'))).toBe(false);
  });
});

describe('replayWindow', () => {
  const row = (n: number, avg: number | null, tag = 'v_an', quality = 0): BucketRow => ({
    bucketMs: min(n),
    deviceId: 'm1',
    tagKey: tag,
    avg,
    quality: avg === null && quality === 0 ? 2 : quality,
  });
  const pairs = [{ deviceId: 'm1', tagKey: 'v_an' }];

  async function run(
    core: AlarmEngineCore,
    rows: BucketRow[],
    fromN: number,
    toN: number,
  ): Promise<{ events: { kind: string; at: number; key: string }[]; reads: [number, number][] }> {
    const events: { kind: string; at: number; key: string }[] = [];
    const reads: [number, number][] = [];
    await replayWindow(
      core,
      { fromMs: min(fromN), toMs: min(toN) },
      pairs,
      async (f, t) => {
        reads.push([f, t]);
        return rows.filter((r) => r.bucketMs >= f && r.bucketMs < t);
      },
      (out: EngineOutput) => {
        for (const c of upserts(out))
          if (c.transition)
            events.push({
              kind: c.transition.kind,
              at: c.transition.at,
              key: c.instance.key,
            });
      },
    );
    return { events, reads };
  }
  const flat = (e: { kind: string }[]) => e.map((x) => x.kind).filter((k) => k !== 'extreme');

  it('raises a breach at the minute it started in, once, and clears it at the minute it ended', async () => {
    const e = engineWith([hiRule()], min(0));
    const rows = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => row(n, n >= 3 && n <= 5 ? 130 : 90));
    const { events } = await run(e, rows, 0, 8);
    expect(events.filter((x) => x.kind !== 'extreme')).toEqual([
      { kind: 'pickup', at: min(3), key: 'hi|m1|hi' },
      { kind: 'dropout', at: min(6), key: 'hi|m1|hi' },
    ]);
    expect(e.snapshot('hi|m1|hi')?.state).toBe('rtn_unacked');
    expect(e.snapshot('hi|m1|hi')?.extremeValue).toBe(130);
  });

  it('keeps the rule delays: stamped with the start of the last minute the delay needed', async () => {
    const e = engineWith(partitionRules([hiRule({ delayOnS: 150 })]).replayable, min(0));
    const rows = [0, 1, 2, 3, 4, 5, 6].map((n) => row(n, n >= 1 ? 130 : 90));
    const { events } = await run(e, rows, 0, 7);
    // first violating minute 1; 150 s needs minutes 1, 2 and 3
    expect(events.find((x) => x.kind === 'pickup')?.at).toBe(min(3));
  });

  it('does not pick up a breach shorter than the on-delay (same debounce as live)', async () => {
    const e = engineWith([hiRule({ delayOnS: 180 })], min(0));
    const rows = [0, 1, 2, 3, 4, 5].map((n) => row(n, n === 2 || n === 3 ? 130 : 90));
    const { events } = await run(e, rows, 0, 6);
    expect(flat(events)).toEqual([]);
  });

  it('continues an alarm that was open before the stop: no second pick-up, no repeat', async () => {
    const e = engineWith([hiRule()], min(0));
    e.restore(
      [
        {
          ruleId: 'hi',
          deviceId: 'm1',
          level: 'hi',
          state: 'active_unacked',
          episode: 1,
          occurrences: 1,
          startedAt: min(-5),
          lastPickupAt: min(-5),
          priority: 'high',
          setpoint: 100,
          lastValue: 120,
          tagKey: 'v_an',
          direction: 'high',
          extremeValue: 120,
        },
      ],
      min(0),
    );
    const rows = [0, 1, 2, 3, 4].map((n) => row(n, 130));
    const { events } = await run(e, rows, 0, 5);
    expect(flat(events)).toEqual([]);
    const s = e.snapshot('hi|m1|hi')!;
    expect(s.state).toBe('active_unacked');
    expect(s.startedAt).toBe(min(-5));
    expect(s.occurrences).toBe(1);
    expect(s.extremeValue).toBe(130);
  });

  it('clears an alarm that was open before the stop when the value came back during the gap', async () => {
    const e = engineWith([hiRule()], min(0));
    e.restore(
      [
        {
          ruleId: 'hi',
          deviceId: 'm1',
          level: 'hi',
          state: 'active_acked',
          episode: 1,
          occurrences: 1,
          startedAt: min(-5),
          lastPickupAt: min(-5),
          priority: 'high',
          setpoint: 100,
          direction: 'high',
          tagKey: 'v_an',
        },
      ],
      min(0),
    );
    const { events } = await run(
      e,
      [0, 1, 2].map((n) => row(n, n === 0 ? 130 : 80)),
      0,
      3,
    );
    expect(events.filter((x) => x.kind !== 'extreme')).toEqual([
      { kind: 'dropout', at: min(1), key: 'hi|m1|hi' },
    ]);
    expect(e.snapshot('hi|m1|hi')?.state).toBe('normal'); // acknowledged and cleared
  });

  it('a hole in the history is a bad reading: a held breach neither raises nor clears', async () => {
    const e = engineWith([hiRule({ delayOnS: 180 })], min(0));
    // violating at minute 1, then nothing stored for minutes 2..9 (collector down too)
    const { events } = await run(e, [row(0, 90), row(1, 130)], 0, 10);
    expect(flat(events)).toEqual([]);
  });

  it('a stored minute without a good reading is a bad reading too', async () => {
    const e = engineWith([hiRule({ delayOnS: 120 })], min(0));
    const rows = [row(0, 130), row(1, null), row(2, null), row(3, null)];
    const { events } = await run(e, rows, 0, 4);
    expect(flat(events)).toEqual([]);
  });

  it('reads the history one chunk at a time and only inside the window', async () => {
    const e = engineWith([hiRule()], min(0));
    const hours = 5;
    const { reads } = await run(e, [], 0, hours * 60);
    expect(reads.length).toBe(hours);
    expect(reads[0]).toEqual([min(0), min(60)]);
    expect(reads[hours - 1]).toEqual([min(240), min(300)]);
  });

  it('replays a full day of ticks quickly', async () => {
    const e = engineWith([hiRule({ delayOnS: 30 })], min(0));
    const rows = Array.from({ length: 1440 }, (_, n) => row(n, n % 100 < 3 ? 130 : 90));
    const t0 = Date.now();
    const { events } = await run(e, rows, 0, 1440);
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(flat(events).filter((k) => k === 'pickup').length).toBeGreaterThan(10);
  });
});

/** F-9a, owner answers 26, 30-33 and 62: the minute's min and max, whole-minute delays. */
describe('replay of stored minutes with their min and max', () => {
  /** [minute, lowest, average, highest] of `v_an`; a missing minute has no entry, `null` = only bad readings. */
  type Minute = [n: number, lo: number, avg: number, hi: number] | [n: number, bad: null];
  const bucket = (
    [n, lo, avg, hi]: Minute | [number, number | null, number?, number?],
    tagKey = 'v_an',
    deviceId = 'm1',
  ): BucketRow => ({
    bucketMs: min(n),
    deviceId,
    tagKey,
    avg: lo === null ? null : avg!,
    min: lo,
    max: lo === null ? null : hi!,
    quality: lo === null ? 3 : 0,
  });
  const flat = (v: number, n: number): Minute => [n, v, v, v];
  const hi = (over = {}) => hiRule(over);
  const lo = (over = {}) => hiRule({ levels: { lo: { setpoint: 80, priority: 'high' } }, ...over });

  /** The replay as the host runs it: rules through `partitionRules`, the history through `replayWindow`. */
  async function replay(
    rules: EngineRule[],
    rows: BucketRow[],
    toN: number,
    opts: { open?: Partial<InstanceSnapshot>; info?: Record<string, DeviceInfo> } = {},
  ) {
    const { replayable } = partitionRules(rules);
    const core = engineWith([], min(0));
    if (opts.info) core.setDeviceInfo(opts.info);
    core.setRules(replayable, min(0));
    if (opts.open) core.restore([opts.open], min(0));
    /** [kind, minute, value] */
    const events: [string, number, number | null][] = [];
    await replayWindow(
      core,
      { fromMs: min(0), toMs: min(toN) },
      readPairs(replayable),
      async (f, t) => rows.filter((r) => r.bucketMs >= f && r.bucketMs < t),
      (out) => {
        for (const c of upserts(out))
          if (c.transition && ['pickup', 'dropout'].includes(c.transition.kind))
            events.push([c.transition.kind, (c.transition.at - min(0)) / M, c.transition.value]);
      },
    );
    return { events, core };
  }
  const times = (e: [string, number, number | null][]) => e.map(([k, n]) => [k, n]);
  const open = (over: Partial<InstanceSnapshot> = {}): Partial<InstanceSnapshot> => ({
    ruleId: 'hi',
    deviceId: 'm1',
    level: 'hi',
    state: 'active_unacked',
    episode: 1,
    occurrences: 1,
    startedAt: min(-5),
    priority: 'high',
    setpoint: 100,
    direction: 'high',
    tagKey: 'v_an',
    ...over,
  });

  it('no delay: a spike the average hides raises on the max, and clears the next minute', async () => {
    const rows = [flat(90, 0), [1, 85, 92, 130] as Minute, flat(90, 2)].map((m) => bucket(m));
    const { events } = await replay([hi()], rows, 3);
    expect(events).toEqual([
      ['pickup', 1, 130],
      ['dropout', 2, 90],
    ]);
  });

  it('no delay: a dip the average hides raises the low limit on the min', async () => {
    const rows = [flat(90, 0), [1, 60, 89, 95] as Minute, flat(90, 2)].map((m) => bucket(m));
    const { events } = await replay([lo()], rows, 3);
    expect(events).toEqual([
      ['pickup', 1, 60],
      ['dropout', 2, 90],
    ]);
  });

  it('a delay under a minute becomes one minute, held by the min of a high limit', async () => {
    // minute 1: only part of the minute over the limit (average too); minute 3: all of it
    const rows = [
      flat(90, 0),
      [1, 95, 120, 130] as Minute,
      flat(90, 2),
      [3, 101, 110, 130] as Minute,
      flat(90, 4),
    ].map((m) => bucket(m));
    const { events } = await replay([hi({ delayOnS: 30 })], rows, 5);
    // exactly as long as the delay raises (answer 39); stamped with the minute the delay ran out in (answer 32)
    expect(events).toEqual([
      ['pickup', 3, 101],
      ['dropout', 4, 90],
    ]);
  });

  it('with a delay the low limit is checked against the max', async () => {
    const part = [flat(90, 0), [1, 60, 70, 85] as Minute, flat(90, 2)].map((m) => bucket(m));
    expect((await replay([lo({ delayOnS: 60 })], part, 3)).events).toEqual([]);
    const whole = [flat(90, 0), [1, 60, 70, 79] as Minute, flat(90, 2)].map((m) => bucket(m));
    expect(times((await replay([lo({ delayOnS: 60 })], whole, 3)).events)).toEqual([
      ['pickup', 1],
      ['dropout', 2],
    ]);
  });

  it('a delay of 150 s needs three whole minutes', async () => {
    const over = (ns: number[]) =>
      [0, 1, 2, 3, 4, 5].map((n) => bucket(flat(ns.includes(n) ? 130 : 90, n)));
    expect((await replay([hi({ delayOnS: 150 })], over([1, 2]), 6)).events).toEqual([]);
    expect(times((await replay([hi({ delayOnS: 150 })], over([1, 2, 3]), 6)).events)).toEqual([
      ['pickup', 3],
      ['dropout', 4],
    ]);
  });

  it('clearing uses the same reading and the deadband: max without a delay, min with one', async () => {
    const db = { abs: 5 };
    const rows = [
      [0, 110, 115, 120] as Minute,
      // average back under the limit, but the max still in the deadband band (95..100)
      [1, 80, 90, 98] as Minute,
      [2, 80, 90, 94] as Minute,
    ].map((m) => bucket(m));
    const plain = await replay([hi({ deadband: db })], rows, 3, { open: open() });
    expect(times(plain.events)).toEqual([['dropout', 2]]);
    // a rule with a delay reads the min, which is back by the deadband in minute 1
    const delayed = await replay([hi({ deadband: db, delayOnS: 30 })], rows, 3, { open: open() });
    expect(times(delayed.events)).toEqual([['dropout', 1]]);
  });

  it('an off delay under a minute becomes one minute', async () => {
    const rows = [flat(130, 0), flat(90, 1), flat(130, 2), flat(90, 3), flat(90, 4)].map((m) =>
      bucket(m),
    );
    const { events } = await replay([hi({ delayOffS: 30 })], rows, 5);
    expect(times(events)).toEqual([
      ['pickup', 0],
      ['dropout', 1],
      ['pickup', 2],
      ['dropout', 3],
    ]);
  });

  it('stamps a delayed alarm with the start of the last minute the delay needed (from answer 32)', async () => {
    /** High from minute `from` up to minute `to`, on whole minutes. */
    const high = (from: number, to: number) =>
      [0, 1, 2, 3, 4, 5, 6].map((n) => bucket(flat(n >= from && n < to ? 130 : 90, n)));
    const found = async (over: object, from: number, to: number) =>
      times((await replay([hi(over)], high(from, to), 7)).events);
    // one minute is enough for 30 s and for 60 s: from that minute to the next, never 0 s
    for (const delayOnS of [30, 60])
      expect(await found({ delayOnS }, 1, 2)).toEqual([
        ['pickup', 1],
        ['dropout', 2],
      ]);
    // 120 s and 150 s: the second and the third minute
    expect(await found({ delayOnS: 120 }, 1, 4)).toEqual([
      ['pickup', 2],
      ['dropout', 4],
    ]);
    expect(await found({ delayOnS: 150 }, 1, 4)).toEqual([
      ['pickup', 3],
      ['dropout', 4],
    ]);
    // the clear delay the same way: back from minute 3, 60 s ends there, 90 s and 120 s a minute later
    for (const [delayOffS, end] of [
      [60, 3],
      [90, 4],
      [120, 4],
    ] as const)
      expect(await found({ delayOffS }, 1, 3)).toEqual([
        ['pickup', 1],
        ['dropout', end],
      ]);
  });

  it('a delay still needs its whole minutes at the end of the window', async () => {
    const rows = [0, 1].map((n) => bucket(flat(130, n)));
    expect((await replay([hi({ delayOnS: 150 })], rows, 2)).events).toEqual([]);
    for (const delayOnS of [90, 120])
      expect(times((await replay([hi({ delayOnS })], rows, 2)).events)).toEqual([['pickup', 1]]);
  });

  it('an alarm open before the stop never ends before the stop', async () => {
    const rows = [0, 1, 2].map((n) => bucket(flat(90, n)));
    for (const delayOffS of [0, 10, 60, 180]) {
      const { events } = await replay([hi({ delayOffS })], rows, 3, { open: open() });
      expect(events).toHaveLength(1);
      expect(events[0]![1]).toBeGreaterThanOrEqual(0);
    }
  });

  it('the replay copies (shortened delays, `delayed`) never reach the live rules', () => {
    const live = hi({ delayOnS: 30, delayOffS: 90 });
    const before = structuredClone(live);
    const [copy] = partitionRules([live]).replayable;
    expect(copy).not.toBe(live);
    expect(copy).toMatchObject({ delayOnS: 0, delayOffS: 60, delayed: { on: true, off: true } });
    expect(live).toStrictEqual(before);
    // the live engine still waits the rule's own 30 s
    const e = engineWith([live], 0);
    expect(transitions(e.ingest([d('m1', 'v_an', 130)], 0))).toEqual([]);
    expect(transitions(e.tick(29 * S))).toEqual([]);
    expect(transitions(e.tick(30 * S))).toEqual(['pickup']);
  });

  it.each([
    ['missing minute', [] as Minute[]],
    ['minute with bad readings only', [[2, null] as Minute]],
  ])('a %s neither raises nor clears, and a running delay starts again', async (_name, hole) => {
    const around = (v: number) => [flat(v, 1), ...hole, flat(v, 3)].map((m) => bucket(m));
    // two good minutes on both sides of the hole do not add up to the three of the delay
    const raised = await replay([hi({ delayOnS: 180 })], around(130), 4);
    expect(raised.events).toEqual([]);
    // and the delay counts again from the minute after the hole
    const longer = [...around(130), bucket(flat(130, 4)), bucket(flat(130, 5))];
    expect(times((await replay([hi({ delayOnS: 180 })], longer, 6)).events)).toEqual([
      ['pickup', 5],
    ]);
    // an open alarm is held through the hole, and a running off delay starts again
    const held = await replay([hi({ delayOffS: 180 })], around(90), 4, { open: open() });
    expect(held.events).toEqual([]);
    expect(held.core.snapshot('hi|m1|hi')?.state).toBe('active_unacked');
  });

  it('finds a spike in the first and in the last minute of a window of exactly 24 hours', async () => {
    const w = planWindow(min(0), min(0) + CATCHUP_CAP_MS)!;
    expect([w.fromMs, w.toMs, w.truncated]).toEqual([min(0), min(1440), false]);
    const rows = Array.from({ length: 1440 }, (_, n) =>
      bucket(n === 0 || n === 1439 ? [n, 90, 91, 130] : flat(90, n)),
    );
    expect(times((await replay([hi()], rows, 1440)).events)).toEqual([
      ['pickup', 0],
      ['dropout', 1],
      ['pickup', 1439],
    ]);
    // with a delay the last minute counts too
    const full = Array.from({ length: 1440 }, (_, n) => bucket(flat(n === 1439 ? 130 : 90, n)));
    expect(times((await replay([hi({ delayOnS: 60 })], full, 1440)).events)).toEqual([
      ['pickup', 1439],
    ]);
  });

  it('reads the min or max of every phase', async () => {
    const rule3 = hi({ phaseTagKeys: ['v_an', 'v_bn', 'v_cn'] });
    const rows = [
      bucket(flat(90, 0), 'v_an'),
      bucket([0, 88, 91, 125], 'v_bn'),
      bucket(flat(90, 0), 'v_cn'),
    ];
    const { events, core } = await replay([rule3], rows, 1);
    expect(events).toEqual([['pickup', 0, 125]]);
    expect(core.snapshot('hi|m1|hi')).toMatchObject({ tagKey: 'v_bn', extremePhase: 'L2' });
  });

  it('two levels (N-12): the alarm level and the warning read the same figure, one value is one alarm', async () => {
    const two = hi({
      twoLevel: true,
      delayOnS: 30,
      levels: {
        hi: { setpoint: 100, priority: 'medium' },
        hihi: { setpoint: 120, priority: 'high' },
      },
    });
    // minute 1: the peak passes both limits, the whole minute only the warning; minute 3: the whole minute both
    const rows = [
      flat(90, 0),
      [1, 105, 115, 130] as Minute,
      flat(90, 2),
      [3, 125, 126, 130] as Minute,
    ].map((m) => bucket(m));
    const { core, events } = await replay([two], rows, 4);
    expect(events).toEqual([
      ['pickup', 1, 105],
      ['dropout', 2, 90],
      ['pickup', 3, 125],
    ]);
    expect(core.snapshot('hi|m1|hihi')?.state).toBe('active_unacked');
    expect(core.snapshot('hi|m1|hi')?.state ?? 'normal').not.toBe('active_unacked');
  });

  it('demand reads the max without a delay and the min with one', async () => {
    const mdi = (delayOnS: number) =>
      rule('demand_mdi', { id: 'd', warnPct: 90, delayOnS, deviceIds: ['m1'] });
    const rows = [bucket([0, 80, 85, 95], 'p_dmd_present')];
    const info = { m1: { contractMdiKw: 100 } };
    expect((await replay([mdi(0)], rows, 1, { info })).events).toEqual([['pickup', 0, 95]]);
    expect((await replay([mdi(60)], rows, 1, { info })).events).toEqual([]);
  });

  it('load current follows the rule, unbalance stays on the averages', async () => {
    const derived = (metric: 'i_load_pct_max' | 'v_unbalance', setpoint: number) =>
      rule('derived_threshold', {
        id: 'dv',
        metric,
        levels: { hi: { setpoint, priority: 'high' } },
      });
    const amps = (['i_a', 'i_b', 'i_c'] as const).map((t) => bucket([0, 40, 50, 95], t));
    const info = { m1: { ratedCurrentA: 100 } };
    expect((await replay([derived('i_load_pct_max', 90)], amps, 1, { info })).events).toEqual([
      ['pickup', 0, 95],
    ]);
    const volts = [
      bucket([0, 230, 230, 300], 'v_an'),
      bucket([0, 230, 230, 230], 'v_bn'),
      bucket([0, 230, 230, 230], 'v_cn'),
    ];
    expect((await replay([derived('v_unbalance', 2)], volts, 1)).events).toEqual([]);
  });

  it.each(['active_unacked', 'active_acked'] as const)(
    'with a clear delay one short dip does not close an alarm that is still on (%s: high, low, two levels, demand, load current)',
    async (state) => {
      const std = { delayOnS: 5, delayOffS: 10 };
      // five minutes on the same side of the limit, one short excursion back in minute 2
      const rows = (usual: Minute, odd: Minute, tag = 'v_an') =>
        [0, 1, 2, 3, 4].map((n) => bucket(n === 2 ? odd : ([n, ...usual.slice(1)] as Minute), tag));
      const above = rows([0, 260, 270, 280], [2, 200, 270, 280]);
      const cases: [EngineRule, BucketRow[], Partial<InstanceSnapshot>][] = [
        [
          hi({ ...std, levels: { hi: { setpoint: 250, priority: 'high' } } }),
          above,
          open({ state, setpoint: 250 }),
        ],
        [
          lo({ ...std, levels: { lo: { setpoint: 250, priority: 'high' } } }),
          rows([0, 220, 230, 240], [2, 220, 230, 300]),
          open({ state, level: 'lo', setpoint: 250, direction: 'low' }),
        ],
        [
          hi({
            ...std,
            twoLevel: true,
            levels: {
              hi: { setpoint: 220, priority: 'medium' },
              hihi: { setpoint: 250, priority: 'high' },
            },
          }),
          above,
          open({ state, level: 'hihi', setpoint: 250 }),
        ],
        [
          rule('demand_mdi', { id: 'd', warnPct: 25, ...std, deviceIds: ['m1'] }),
          rows([0, 260, 270, 280], [2, 200, 270, 280], 'p_dmd_present'),
          open({ state, ruleId: 'd', level: 'warn', setpoint: 25, tagKey: 'p_dmd_present' }),
        ],
        [
          rule('derived_threshold', {
            id: 'dv',
            metric: 'i_load_pct_max',
            ...std,
            levels: { hi: { setpoint: 25, priority: 'high' } },
          }),
          (['i_a', 'i_b', 'i_c'] as const).flatMap((t) =>
            rows([0, 260, 270, 280], [2, 200, 270, 280], t),
          ),
          open({ state, ruleId: 'dv', setpoint: 25, tagKey: null }),
        ],
      ];
      for (const [r, history, snap] of cases) {
        const info = { m1: { contractMdiKw: 1000, ratedCurrentA: 1000 } };
        const { events, core } = await replay([r], history, 5, { open: snap, info });
        expect(events).toEqual([]);
        expect(core.snapshot(`${snap.ruleId}|m1|${snap.level}`)).toMatchObject({
          state,
          episode: 1,
          occurrences: 1,
          startedAt: min(-5),
        });
      }
    },
  );

  it('with a clear delay an alarm clears once whole minutes are back; without one it clears as before', async () => {
    const rows = [flat(130, 0), [1, 80, 90, 130] as Minute, flat(90, 2), flat(90, 3)].map((m) =>
      bucket(m),
    );
    const held = await replay([hi({ delayOnS: 5, delayOffS: 10 })], rows, 4, { open: open() });
    expect(times(held.events)).toEqual([['dropout', 2]]);
    // no clear delay (60/0): the minute's min clears it, as for the raise
    const plain = await replay([hi({ delayOnS: 60 })], rows, 4, { open: open() });
    expect(times(plain.events)).toEqual([['dropout', 1]]);
  });

  it('demand summed over two incomers reads each max without a delay and each min with one', async () => {
    const mdi = (delayOnS: number, warnPct: number) =>
      rule('demand_mdi', {
        id: 'd',
        warnPct,
        delayOnS,
        deviceIds: ['m1'],
        sumDeviceIds: ['m2', 'm3'],
      });
    // sum of the minimums 80, of the averages 100, of the maximums 120 kW
    const rows = ['m2', 'm3'].map((dev) => bucket([0, 40, 50, 60], 'p_dmd_present', dev));
    const info = { m1: { contractMdiKw: 100 } };
    expect((await replay([mdi(0, 110)], rows, 1, { info })).events).toEqual([['pickup', 0, 120]]);
    expect((await replay([mdi(60, 90)], rows, 1, { info })).events).toEqual([]);
    expect((await replay([mdi(60, 70)], rows, 1, { info })).events).toEqual([['pickup', 0, 80]]);
  });

  it('load current with a delay is held by the minimum, not the average', async () => {
    const load = rule('derived_threshold', {
      id: 'dv',
      metric: 'i_load_pct_max',
      delayOnS: 60,
      levels: { hi: { setpoint: 90, priority: 'high' } },
    });
    const amps = (lowest: number) =>
      (['i_a', 'i_b', 'i_c'] as const).map((t) => bucket([0, lowest, 95, 96], t));
    const info = { m1: { ratedCurrentA: 100 } };
    expect((await replay([load], amps(40), 1, { info })).events).toEqual([]);
    expect((await replay([load], amps(92), 1, { info })).events).toEqual([['pickup', 0, 92]]);
  });

  it('a limit a user put on a power-factor reading is not rechecked either (answer 33)', () => {
    const p = partitionRules([
      hiRule({ id: 'a', tagKey: 'pf_total' }),
      hiRule({ id: 'b', tagKey: 'pf_total', phaseTagKeys: ['pf_a', 'pf_b', 'pf_c'] }),
      hiRule({ id: 'c' }),
      // the phases alone make it a power-factor rule
      hiRule({ id: 'e', tagKey: 'v_an', phaseTagKeys: ['pf_a', 'pf_b', 'pf_c'] }),
    ]);
    expect(p.replayable.map((r) => r.id)).toEqual(['c']);
    expect(Object.fromEntries(p.skipped)).toEqual({ pf_min: 3 });
  });

  it('a bad reading does not restart a running delay of the live alarms', () => {
    const run = (e: AlarmEngineCore, v: number) => {
      const out: string[] = [];
      const at = (s: number, value: number | null) => {
        out.push(...transitions(e.ingest([d('m1', 'v_an', value, value === null ? 3 : 0)], s * S)));
        out.push(...transitions(e.tick(s * S)));
      };
      at(0, v);
      at(5, null);
      at(8, v);
      out.push(...transitions(e.tick(10 * S)));
      return out.filter((k) => k !== 'extreme');
    };
    // on delay 10 s: counted from second 0, not from second 8
    expect(run(engineWith([hi({ delayOnS: 10 })], 0), 130)).toEqual(['pickup']);
    // off delay 10 s of an open alarm, the same
    const e = engineWith([hi({ delayOffS: 10 })], 0);
    e.restore([open({ startedAt: 0 })], 0);
    expect(run(e, 90)).toEqual(['dropout']);
  });

  it('power factor is not replayed; delays are copied as the replay counts them, the live rules unchanged', () => {
    const rules = [
      rule('pf_min', { id: 'pf', min: 0.9, lagOnly: false }),
      hi({ delayOnS: 1, delayOffS: 61 }),
    ];
    const p = partitionRules(rules);
    // 1 s: decided by the minute it starts in; 61 s: by the next one
    expect(p.replayable.map((r) => [r.id, r.delayOnS, r.delayOffS, r.delayed])).toEqual([
      ['hi', 0, 60, { on: true, off: true }],
    ]);
    expect(Object.fromEntries(p.skipped)).toEqual({ pf_min: 1 });
    expect(rules[1]).toMatchObject({ delayOnS: 1, delayOffS: 61 });
    expect([0, 60, 90].map(wholeMinutes)).toEqual([0, 60, 120]);
  });
});
