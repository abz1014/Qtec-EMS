import {
  BUCKET_MS,
  CATCHUP_CAP_MS,
  partitionRules,
  planWindow,
  readPairs,
  replayWindow,
  type BucketRow,
} from './catchup';
import { AlarmEngineCore } from './engine';
import type { EngineOutput } from './state';
import { T0, engineWith, hiRule, rule, upserts } from './testkit';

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
    expect(p.replayable.map((r) => r.id)).toEqual(['hi', 'd', 'pf', 'dv']);
    expect(Object.fromEntries(p.skipped)).toEqual({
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
        'm1|pf_total',
        'm1|pf_total_lead',
        'm1|p_total',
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
            events.push({ kind: c.transition.kind, at: c.transition.at, key: c.instance.key });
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

  it('keeps the rule delays exactly: on-delay counts from the first violating minute', async () => {
    const e = engineWith([hiRule({ delayOnS: 150 })], min(0));
    const rows = [0, 1, 2, 3, 4, 5, 6].map((n) => row(n, n >= 1 ? 130 : 90));
    const { events } = await run(e, rows, 0, 7);
    // first violating minute 1, delay 150 s: the live engine would pick up at minute 1 + 150 s
    expect(events.find((x) => x.kind === 'pickup')?.at).toBe(min(1) + 150_000);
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
