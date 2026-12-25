import { AlarmEngineCore } from './engine';
import { buildSystemRules, SYSTEM_RULE_IDS } from './system-rules';
import { S, T0, d, engineWith, hiRule, incidents, rule, transitions, upserts } from './testkit';

const KEY = 'hi|m1|hi';

describe('threshold: pick-up, deadband and drop-out', () => {
  it('picks up on crossing and drops out only past setpoint minus deadband', () => {
    const e = engineWith([hiRule({ deadband: { abs: 5 } })]);
    expect(transitions(e.ingest([d('m1', 'v_an', 100)], T0))).toEqual([]);
    expect(transitions(e.ingest([d('m1', 'v_an', 101)], T0 + S))).toEqual(['pickup']);
    expect(e.snapshot(KEY)?.state).toBe('active_unacked');
    // inside the deadband: neither raises nor clears
    expect(transitions(e.ingest([d('m1', 'v_an', 97)], T0 + 2 * S))).toEqual([]);
    expect(e.snapshot(KEY)?.state).toBe('active_unacked');
    expect(transitions(e.ingest([d('m1', 'v_an', 94.9)], T0 + 3 * S))).toEqual(['dropout']);
    expect(e.snapshot(KEY)?.state).toBe('rtn_unacked');
  });
  it('supports a percentage deadband', () => {
    const e = engineWith([hiRule({ deadband: { pct: 10 } })]);
    e.ingest([d('m1', 'v_an', 120)], T0);
    expect(transitions(e.ingest([d('m1', 'v_an', 91)], T0 + S))).toEqual([]);
    expect(transitions(e.ingest([d('m1', 'v_an', 89)], T0 + 2 * S))).toEqual(['dropout']);
  });
  it('handles low levels symmetrically', () => {
    const e = engineWith([
      hiRule({
        id: 'lo',
        levels: { lo: { setpoint: 200, priority: 'medium' } },
        deadband: { abs: 3 },
      }),
    ]);
    expect(transitions(e.ingest([d('m1', 'v_an', 199)], T0))).toEqual(['pickup']);
    expect(transitions(e.ingest([d('m1', 'v_an', 202)], T0 + S))).toEqual([]);
    expect(transitions(e.ingest([d('m1', 'v_an', 203.5)], T0 + 2 * S))).toEqual(['dropout']);
  });
  it('tracks extreme value, phase and time while active', () => {
    const e = engineWith([hiRule({ phaseTagKeys: ['v_an', 'v_bn', 'v_cn'] })]);
    e.ingest([d('m1', 'v_an', 105), d('m1', 'v_bn', 90), d('m1', 'v_cn', 90)], T0);
    e.ingest([d('m1', 'v_bn', 112)], T0 + S);
    expect(e.snapshot(KEY)).toMatchObject({
      extremeValue: 112,
      extremePhase: 'L2',
      extremeAt: T0 + S,
      lastValue: 112,
    });
    e.ingest([d('m1', 'v_bn', 108)], T0 + 2 * S);
    expect(e.snapshot(KEY)?.extremeValue).toBe(112);
  });
  it('throttles extreme transitions to one per 5 s', () => {
    const e = engineWith([hiRule()]);
    e.ingest([d('m1', 'v_an', 101)], T0);
    expect(transitions(e.ingest([d('m1', 'v_an', 102)], T0 + S))).toEqual([]);
    expect(transitions(e.ingest([d('m1', 'v_an', 103)], T0 + 6 * S))).toEqual(['extreme']);
  });
});

describe('delays', () => {
  it('requires the condition held continuously for delayOnS', () => {
    const e = engineWith([hiRule({ delayOnS: 5 })]);
    expect(transitions(e.ingest([d('m1', 'v_an', 101)], T0))).toEqual([]);
    expect(transitions(e.tick(T0 + 4 * S))).toEqual([]);
    e.ingest([d('m1', 'v_an', 99)], T0 + 4500); // dip resets the timer
    e.ingest([d('m1', 'v_an', 101)], T0 + 5 * S);
    expect(transitions(e.tick(T0 + 9 * S))).toEqual([]);
    expect(transitions(e.tick(T0 + 10 * S))).toEqual(['pickup']);
  });
  it('requires delayOffS before dropping out and a relapse resets it', () => {
    const e = engineWith([hiRule({ delayOffS: 10 })]);
    e.ingest([d('m1', 'v_an', 101)], T0);
    e.ingest([d('m1', 'v_an', 90)], T0 + S);
    expect(transitions(e.tick(T0 + 10 * S))).toEqual([]);
    e.ingest([d('m1', 'v_an', 101)], T0 + 10 * S); // relapse
    e.ingest([d('m1', 'v_an', 90)], T0 + 11 * S);
    expect(transitions(e.tick(T0 + 20 * S))).toEqual([]);
    expect(transitions(e.tick(T0 + 21 * S))).toEqual(['dropout']);
  });
});

describe('quality hold', () => {
  it('bad quality never raises, clears or shows as zero', () => {
    const e = engineWith([hiRule({ delayOffS: 1 })]);
    expect(transitions(e.ingest([d('m1', 'v_an', 500, 2)], T0))).toEqual([]);
    expect(transitions(e.ingest([d('m1', 'v_an', null, 0)], T0 + S))).toEqual([]);
    e.ingest([d('m1', 'v_an', 101)], T0 + 2 * S);
    e.ingest([d('m1', 'v_an', 50, 3)], T0 + 3 * S);
    expect(transitions(e.tick(T0 + 60 * S))).toEqual([]);
    expect(e.snapshot(KEY)).toMatchObject({ state: 'active_unacked', lastValue: 101 });
  });
  it('an offline device holds threshold alarms (comm loss reports it)', () => {
    const e = engineWith([hiRule()]);
    e.ingest([d('m1', 'v_an', 101)], T0);
    e.deviceStatus('m1', false, T0 + S);
    expect(transitions(e.ingest([d('m1', 'v_an', 10)], T0 + 2 * S))).toEqual([]);
    expect(e.snapshot(KEY)?.state).toBe('active_unacked');
  });
});

describe('ack, re-arm and states', () => {
  it('walks the AD-B3 states and re-arms with occurrences + 1', () => {
    const e = engineWith([hiRule()]);
    e.ingest([d('m1', 'v_an', 101)], T0);
    expect(e.ack(KEY, T0 + S, 'u1', 'seen').ok).toBe(true);
    expect(e.snapshot(KEY)?.state).toBe('active_acked');
    expect(e.counts()).toMatchObject({ high: 1, unacked: 0 });
    e.ingest([d('m1', 'v_an', 90)], T0 + 2 * S);
    expect(e.snapshot(KEY)?.state).toBe('normal');
    expect(e.counts().high).toBe(0);
    e.ingest([d('m1', 'v_an', 102)], T0 + 3 * S);
    expect(e.snapshot(KEY)).toMatchObject({ state: 'active_unacked', occurrences: 2, episode: 2 });
    // drop out without ack: rtn_unacked, still counted
    e.ingest([d('m1', 'v_an', 90)], T0 + 4 * S);
    expect(e.snapshot(KEY)?.state).toBe('rtn_unacked');
    expect(e.counts()).toMatchObject({ high: 1, unacked: 1 });
    // pick-up from rtn_unacked re-arms
    e.ingest([d('m1', 'v_an', 103)], T0 + 5 * S);
    expect(e.snapshot(KEY)).toMatchObject({ state: 'active_unacked', occurrences: 3 });
    e.ingest([d('m1', 'v_an', 90)], T0 + 6 * S);
    expect(e.ack(KEY, T0 + 7 * S).ok).toBe(true);
    expect(e.snapshot(KEY)?.state).toBe('normal');
    expect(e.counts()).toMatchObject({ high: 0, unacked: 0 });
  });
  it('ack of a normal or unknown alarm is a no-op', () => {
    const e = engineWith([hiRule()]);
    expect(e.ack('nope', T0).ok).toBe(false);
    e.ingest([d('m1', 'v_an', 101)], T0);
    e.ack(KEY, T0);
    e.ack(KEY, T0); // already acked
    expect(e.ack(KEY, T0 + S).ok).toBe(false);
  });
  it('records the actor and note on the ack transition', () => {
    const e = engineWith([hiRule()]);
    e.ingest([d('m1', 'v_an', 101)], T0);
    const o = e.ack(KEY, T0 + S, 'u7', 'breaker checked');
    expect(upserts(o)[0]?.transition).toMatchObject({
      kind: 'ack',
      actorId: 'u7',
      note: 'breaker checked',
    });
  });
});

describe('levels and escalation', () => {
  const levels = {
    hi: { setpoint: 100, priority: 'medium' as const },
    hihi: { setpoint: 120, priority: 'high' as const },
  };
  it('keeps one instance per level and highlights the most severe active one', () => {
    const e = engineWith([hiRule({ levels })]);
    e.ingest([d('m1', 'v_an', 105)], T0);
    expect(e.snapshot('hi|m1|hi')).toMatchObject({
      state: 'active_unacked',
      priority: 'medium',
      highlighted: true,
    });
    const o = e.ingest([d('m1', 'v_an', 125)], T0 + S);
    expect(transitions(o)).toContain('pickup');
    expect(e.snapshot('hi|m1|hihi')).toMatchObject({ priority: 'high', highlighted: true });
    expect(e.snapshot('hi|m1|hi')?.highlighted).toBe(false);
    expect(e.counts()).toMatchObject({ high: 1, medium: 1 });
    // fall back below hihi only
    e.ingest([d('m1', 'v_an', 110)], T0 + 2 * S);
    expect(e.snapshot('hi|m1|hihi')?.state).toBe('rtn_unacked');
    expect(e.snapshot('hi|m1|hi')).toMatchObject({ state: 'active_unacked', highlighted: true });
  });
});

describe('rate of change', () => {
  const roc = rule('rate_of_change', {
    id: 'roc',
    tagKey: 'p_total',
    delta: 50,
    windowS: 10,
    direction: 'rise',
  });
  it('raises on a rise within the window and clears when the window moves on', () => {
    const e = engineWith([roc]);
    e.ingest([d('m1', 'p_total', 100)], T0);
    e.ingest([d('m1', 'p_total', 120)], T0 + 3 * S);
    expect(e.snapshot('roc|m1|on')).toBeUndefined();
    expect(transitions(e.ingest([d('m1', 'p_total', 160)], T0 + 5 * S))).toEqual(['pickup']);
    expect(e.snapshot('roc|m1|on')?.extremeValue).toBe(60);
    expect(transitions(e.tick(T0 + 8 * S))).toEqual([]);
    // the t0 sample leaves the window after 10 s and the 120 sample after 13 s: the change shrinks
    expect(transitions(e.tick(T0 + 14 * S))).toEqual(['dropout']);
  });
  it('fall and both directions', () => {
    const fall = { ...roc, id: 'f', direction: 'fall' as const };
    const e = engineWith([fall]);
    e.ingest([d('m1', 'p_total', 200)], T0);
    expect(transitions(e.ingest([d('m1', 'p_total', 140)], T0 + S))).toEqual(['pickup']);
    const both = engineWith([{ ...roc, id: 'b', direction: 'both' as const }]);
    both.ingest([d('m1', 'p_total', 100)], T0);
    expect(transitions(both.ingest([d('m1', 'p_total', 160)], T0 + S))).toEqual(['pickup']);
  });
});

describe('stale', () => {
  const stale = rule('stale', {
    id: 'st',
    tagKey: '*',
    maxAgeS: 10,
    category: 'system_health',
    priority: 'low',
  });
  it('raises from the tick when nothing updated while online, clears on a new value', () => {
    const e = engineWith([stale]);
    e.deviceStatus('m1', true, T0);
    e.ingest([d('m1', 'p_total', 1)], T0);
    expect(transitions(e.tick(T0 + 9 * S))).toEqual([]);
    expect(transitions(e.tick(T0 + 11 * S))).toEqual(['pickup']);
    expect(transitions(e.ingest([d('m1', 'p_total', 1)], T0 + 12 * S))).toEqual(['dropout']);
  });
  it('is quiet for an offline device (comm loss reports it) and honours q=1', () => {
    const e = engineWith([stale]);
    e.deviceStatus('m1', true, T0);
    e.ingest([d('m1', 'p_total', 1)], T0);
    e.deviceStatus('m1', false, T0 + S);
    expect(transitions(e.tick(T0 + 30 * S))).toEqual([]);
    const f = engineWith([stale]);
    f.deviceStatus('m1', true, T0);
    expect(transitions(f.ingest([d('m1', 'p_total', 1, 1)], T0))).toEqual(['pickup']);
  });
});

describe('communication loss and live source', () => {
  const rules = () => buildSystemRules({ siteId: 's1', allDeviceIds: ['m1', 'm2'] });
  it('raises comm loss after the 15 s delay', () => {
    const e = engineWith(rules());
    e.deviceStatus('m1', true, T0);
    e.deviceStatus('m1', false, T0 + S);
    expect(transitions(e.tick(T0 + 15 * S))).toEqual([]);
    expect(transitions(e.tick(T0 + 16 * S))).toEqual(['pickup']);
    expect(e.snapshot('sys.comm_lost|m1|on')).toMatchObject({
      priority: 'high',
      category: 'system_health',
    });
  });
  it('upstream down raises the live source alarm, not comm losses', () => {
    const e = engineWith(rules());
    e.deviceStatus('m1', true, T0);
    e.setUpstream(false, T0 + S);
    e.deviceStatus('m1', false, T0 + S);
    expect(transitions(e.tick(T0 + 5 * S))).toEqual([]);
    expect(transitions(e.tick(T0 + 7 * S))).toEqual(['pickup']);
    expect(e.snapshot('sys.live_source||on')?.state).toBe('active_unacked');
    expect(e.snapshot('sys.comm_lost|m1|on')).toBeUndefined();
    expect(transitions(e.setUpstream(true, T0 + 8 * S))).toEqual(['dropout']);
  });
});

describe('chatter guard', () => {
  it('more than N pick-ups per rule per minute sets chattering and raises the system alarm', () => {
    const e = new AlarmEngineCore({ chatterMaxPerMin: 3 });
    e.setRules([hiRule(), ...buildSystemRules({ siteId: 's1', allDeviceIds: ['m1'] })], T0);
    let t = T0;
    for (let i = 0; i < 4; i++) {
      e.ingest([d('m1', 'v_an', 101)], t);
      t += S;
      e.ingest([d('m1', 'v_an', 90)], t);
      t += S;
    }
    expect(e.snapshot(KEY)?.chattering).toBe(true);
    expect(e.snapshot(`${SYSTEM_RULE_IDS.chattering}|hi|on`)).toMatchObject({
      state: 'active_unacked',
      priority: 'info',
    });
    // a quiet minute resets it
    const o = e.tick(t + 61 * S);
    expect(transitions(o)).toContain('dropout');
    expect(e.snapshot(KEY)?.chattering).toBe(false);
  });
});

describe('power factor', () => {
  const pf = rule('pf_min', {
    id: 'pf',
    min: 0.9,
    lagOnly: true,
    minLoadKw: 10,
    priority: 'low',
  });
  it('lagging below the minimum raises; leading does not; light load is gated', () => {
    const e = engineWith([pf]);
    e.ingest([d('m1', 'p_total', 50), d('m1', 'pf_total_lead', 0), d('m1', 'pf_total', 0.8)], T0);
    expect(e.snapshot('pf|m1|on')?.state).toBe('active_unacked');
    const f = engineWith([pf]);
    f.ingest([d('m1', 'p_total', 50), d('m1', 'pf_total_lead', 1), d('m1', 'pf_total', 0.8)], T0);
    expect(f.snapshot('pf|m1|on')).toBeUndefined();
    const g = engineWith([pf]);
    g.ingest([d('m1', 'p_total', 5), d('m1', 'pf_total_lead', 0), d('m1', 'pf_total', 0.5)], T0);
    expect(g.snapshot('pf|m1|on')).toBeUndefined();
  });
  it('drops out only past the deadband and applies kwFactor to the load gate', () => {
    const e = engineWith([pf]);
    e.setDeviceInfo({ m1: { kwFactor: 0.001 } });
    e.ingest(
      [d('m1', 'p_total', 20_000), d('m1', 'pf_total_lead', 0), d('m1', 'pf_total', 0.85)],
      T0,
    ); // 20 kW
    expect(e.snapshot('pf|m1|on')?.state).toBe('active_unacked');
    expect(transitions(e.ingest([d('m1', 'pf_total', 0.91)], T0 + S))).toEqual([]);
    expect(transitions(e.ingest([d('m1', 'pf_total', 0.93)], T0 + 2 * S))).toEqual(['dropout']);
  });
});

describe('demand MDI from a node total', () => {
  it('uses the resolved total meter and its contract MDI, warn and high levels', () => {
    // a node scope resolves to the node's isTotal meter: the engine only sees that device
    const mdi = rule('demand_mdi', {
      id: 'mdi',
      deviceIds: ['total'],
      category: 'energy',
      priority: 'medium',
      highPct: 100,
    });
    const e = engineWith([mdi]);
    e.setDeviceInfo({ total: { contractMdiKw: 1000 } });
    e.ingest([d('total', 'p_dmd_present', 920)], T0);
    expect(e.snapshot('mdi|total|warn')).toMatchObject({ state: 'active_unacked', lastValue: 92 });
    expect(e.snapshot('mdi|total|high')).toBeUndefined();
    e.ingest([d('total', 'p_dmd_present', 1010)], T0 + S);
    expect(e.snapshot('mdi|total|high')).toMatchObject({
      priority: 'high',
      state: 'active_unacked',
    });
    e.ingest([d('total', 'p_dmd_present', 880)], T0 + 2 * S);
    expect(e.snapshot('mdi|total|warn')?.state).toBe('rtn_unacked');
  });
  it('is unknown without a contract MDI', () => {
    const mdi = rule('demand_mdi', { id: 'mdi', deviceIds: ['total'] });
    const e = engineWith([mdi]);
    e.ingest([d('total', 'p_dmd_present', 920)], T0);
    expect(e.snapshot('mdi|total|warn')).toBeUndefined();
  });
});

describe('demand MDI summed over several incomers', () => {
  const sumRule = () =>
    rule('demand_mdi', {
      id: 'mdi',
      deviceIds: ['a'],
      sumDeviceIds: ['a', 'b'],
      category: 'energy',
    });

  it('sums the kW of every incomer and reacts to a change on any of them', () => {
    const e = engineWith([sumRule()]);
    e.setDeviceInfo({ a: { contractMdiKw: 1000 }, b: {} });
    e.ingest([d('a', 'p_dmd_present', 500)], T0);
    expect(e.snapshot('mdi|a|warn')).toBeUndefined(); // b has no reading yet: unknown, no partial sum
    e.ingest([d('b', 'p_dmd_present', 450)], T0 + S);
    expect(e.snapshot('mdi|a|warn')).toMatchObject({ state: 'active_unacked', lastValue: 95 });
    e.ingest([d('b', 'p_dmd_present', 100)], T0 + 2 * S); // only b changed
    expect(e.snapshot('mdi|a|warn')?.state).toBe('rtn_unacked');
  });

  it('a bad reading on one incomer makes the demand unknown (holds the state)', () => {
    const e = engineWith([sumRule()]);
    e.setDeviceInfo({ a: { contractMdiKw: 1000 }, b: {} });
    e.ingest([d('a', 'p_dmd_present', 600), d('b', 'p_dmd_present', 400)], T0);
    expect(e.snapshot('mdi|a|warn')?.state).toBe('active_unacked');
    e.ingest([{ ...d('b', 'p_dmd_present', 0), q: 3 }], T0 + S);
    expect(e.snapshot('mdi|a|warn')?.state).toBe('active_unacked');
  });

  it('meter mode and a single incomer read that one device only', () => {
    const e = engineWith([rule('demand_mdi', { id: 'mdi', deviceIds: ['b'] })]);
    e.setDeviceInfo({ b: { contractMdiKw: 1000 } });
    e.ingest([d('a', 'p_dmd_present', 900), d('b', 'p_dmd_present', 920)], T0);
    expect(e.snapshot('mdi|b|warn')).toMatchObject({ lastValue: 92 });
    expect(e.snapshot('mdi|a|warn')).toBeUndefined();
  });
});

describe('derived thresholds', () => {
  it('voltage unbalance from phase voltages and load percent from rated current', () => {
    const unb = rule('derived_threshold', {
      id: 'unb',
      metric: 'v_unbalance',
      levels: { hi: { setpoint: 2, priority: 'medium' } },
    });
    const e = engineWith([unb]);
    e.ingest([d('m1', 'v_an', 230), d('m1', 'v_bn', 230), d('m1', 'v_cn', 230)], T0);
    expect(e.snapshot('unb|m1|hi')).toBeUndefined();
    e.ingest([d('m1', 'v_cn', 245)], T0 + S);
    expect(e.snapshot('unb|m1|hi')?.state).toBe('active_unacked');
    const load = rule('derived_threshold', {
      id: 'ld',
      metric: 'i_load_pct_max',
      category: 'energy',
      levels: { hi: { setpoint: 90, priority: 'low' } },
    });
    const f = engineWith([load]);
    f.setDeviceInfo({ m1: { ratedCurrentA: 100 } });
    f.ingest([d('m1', 'i_a', 50), d('m1', 'i_b', 95), d('m1', 'i_c', 60)], T0);
    expect(f.snapshot('ld|m1|hi')).toMatchObject({ state: 'active_unacked', lastValue: 95 });
  });
});

describe('shelving and suppression (AD-B3 counting)', () => {
  it('shelved alarms leave the counters, keep recording pick-ups, and return on expiry', () => {
    const e = engineWith([hiRule()]);
    e.ingest([d('m1', 'v_an', 101)], T0);
    expect(e.counts()).toMatchObject({ high: 1, unacked: 1, shelved: 0 });
    expect(e.shelve(KEY, 30, T0 + S, 'u1', 'planned').ok).toBe(true);
    expect(e.counts()).toMatchObject({ high: 0, unacked: 0, shelved: 1 });
    // drop out and pick up again while shelved: occurrences increments, nothing counted
    e.ingest([d('m1', 'v_an', 90)], T0 + 2 * S);
    e.ingest([d('m1', 'v_an', 105)], T0 + 3 * S);
    expect(e.snapshot(KEY)).toMatchObject({
      occurrences: 2,
      shelvedUntil: T0 + S + 30 * 60_000,
    });
    expect(e.counts()).toMatchObject({ high: 0, shelved: 1 });
    // expiry: back in the counts with its previous ack status (still unacked)
    const o = e.tick(T0 + S + 31 * 60_000);
    expect(transitions(o)).toEqual(['unshelve']);
    expect(e.counts()).toMatchObject({ high: 1, unacked: 1, shelved: 0 });
  });
  it('caps a shelve at 24 h and cannot shelve a normal alarm', () => {
    const e = engineWith([hiRule()]);
    expect(e.shelve(KEY, 60, T0).ok).toBe(false);
    e.ingest([d('m1', 'v_an', 101)], T0);
    e.shelve(KEY, 99_999, T0);
    expect(e.snapshot(KEY)?.shelvedUntil).toBe(T0 + 24 * 3600 * 1000);
  });
  it('unshelve by hand restores the counts', () => {
    const e = engineWith([hiRule()]);
    e.ingest([d('m1', 'v_an', 101)], T0);
    e.shelve(KEY, 10, T0);
    expect(e.unshelve(KEY, T0 + S).ok).toBe(true);
    expect(e.counts().high).toBe(1);
  });
  it('a disabled rule suppresses its alarms (excluded, unsuppress on return)', () => {
    const r = hiRule();
    const e = engineWith([r]);
    e.ingest([d('m1', 'v_an', 101)], T0);
    const o = e.setRules([{ ...r, enabled: false }], T0 + S);
    expect(transitions(o)).toEqual(['suppress']);
    expect(e.snapshot(KEY)?.suppressed).toBe(true);
    expect(e.counts()).toMatchObject({ high: 0, unacked: 0 });
    // no evaluation while suppressed
    expect(transitions(e.ingest([d('m1', 'v_an', 50)], T0 + 2 * S))).toEqual([]);
    expect(e.snapshot(KEY)?.state).toBe('active_unacked');
    expect(transitions(e.setRules([r], T0 + 3 * S))).toEqual(['unsuppress', 'dropout']);
    expect(e.counts().high).toBe(1);
  });
  it('a disabled or retired device suppresses; leaving the scope suppresses too', () => {
    const e = engineWith([hiRule({ deviceIds: ['m1', 'm2'] })]);
    e.ingest([d('m1', 'v_an', 101), d('m2', 'v_an', 101)], T0);
    expect(e.counts().high).toBe(2);
    expect(transitions(e.setDisabledDevices(['m1'], T0 + S))).toEqual(['suppress']);
    expect(e.counts().high).toBe(1);
    e.setRules([hiRule({ deviceIds: ['m2'] })], T0 + 2 * S);
    e.setDisabledDevices([], T0 + 2 * S);
    expect(e.snapshot('hi|m1|hi')?.suppressed).toBe(true);
    expect(e.counts().high).toBe(1);
  });
  it('a deleted rule closes its alarms', () => {
    const e = engineWith([hiRule()]);
    e.ingest([d('m1', 'v_an', 101)], T0);
    const o = e.setRules([], T0 + S);
    expect(transitions(o)).toEqual(['dropout']);
    expect(e.snapshot(KEY)).toBeUndefined();
    expect(e.counts().high).toBe(0);
  });
  it('info alarms are counted in info only', () => {
    const e = engineWith([hiRule({ levels: { hi: { setpoint: 1, priority: 'info' } } })]);
    e.ingest([d('m1', 'v_an', 5)], T0);
    expect(e.counts()).toMatchObject({ info: 1, high: 0, medium: 0, low: 0 });
  });
});

describe('counts frame and restore', () => {
  it('emits alarm_counts only when the counts change', () => {
    const e = engineWith([hiRule()]);
    expect(e.ingest([d('m1', 'v_an', 101)], T0).frames.map((f) => f.type)).toEqual([
      'alarm',
      'alarm_counts',
    ]);
    expect(
      e.ingest([d('m1', 'v_an', 102)], T0 + S).frames.some((f) => f.type === 'alarm_counts'),
    ).toBe(false);
  });
  it('restores active alarms from snapshots', () => {
    const a = engineWith([hiRule()]);
    a.ingest([d('m1', 'v_an', 101)], T0);
    const snaps = a.snapshots();
    const b = engineWith([hiRule()]);
    b.restore(snaps, T0 + S);
    expect(b.snapshot(KEY)).toMatchObject({ state: 'active_unacked', occurrences: 1 });
    expect(b.counts().high).toBe(1);
    b.ingest([d('m1', 'v_an', 90)], T0 + 2 * S);
    expect(b.snapshot(KEY)?.state).toBe('rtn_unacked');
  });
});

describe('built-in system rules, events and data health', () => {
  const sys = () => buildSystemRules({ siteId: 's1', allDeviceIds: ['m1', 'm2'] });
  it('ships the six rev 3 rules plus engine checks, enabled', () => {
    const names = sys().map((r) => r.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'Meter communication lost',
        'Live data source unavailable',
        'Stale values',
        'Data health below 90 % (1 h)',
        'Counter reset',
        'Collector restarted',
      ]),
    );
    expect(sys().every((r) => r.enabled && r.builtIn)).toBe(true);
  });
  it('only priority and enabled can be overridden', () => {
    const rules = buildSystemRules({
      siteId: 's1',
      allDeviceIds: ['m1'],
      overrides: [{ ruleId: SYSTEM_RULE_IDS.commLost, priority: 'medium', enabled: false }],
    });
    const r = rules.find((x) => x.id === SYSTEM_RULE_IDS.commLost)!;
    expect(r).toMatchObject({ priority: 'medium', enabled: false, delayOnS: 15 });
  });
  it('data health raises below minPct and clears above', () => {
    const e = engineWith(sys());
    expect(transitions(e.dataHealth([{ deviceId: 'm1', pct: 70 }], T0))).toEqual(['pickup']);
    expect(e.snapshot('sys.data_health|m1|on')?.priority).toBe('medium');
    expect(transitions(e.dataHealth([{ deviceId: 'm1', pct: 95 }], T0 + 300 * S))).toEqual([
      'dropout',
    ]);
    expect(transitions(e.dataHealth([{ deviceId: 'm2', pct: null }], T0))).toEqual([]);
  });
  it('counter_reset events pick up and return at once, needing an ack; events are deduplicated', () => {
    const e = engineWith(sys());
    const ev = { id: 7, time: T0, kind: 'counter_reset', deviceId: 'm1' };
    expect(transitions(e.events([ev], T0))).toEqual(['pickup', 'dropout']);
    expect(e.snapshot('sys.counter_reset|m1|on')).toMatchObject({
      state: 'rtn_unacked',
      priority: 'low',
    });
    expect(transitions(e.events([ev], T0 + S))).toEqual([]);
    expect(e.ack('sys.counter_reset|m1|on', T0 + 2 * S).ok).toBe(true);
    expect(e.snapshot('sys.counter_reset|m1|on')?.state).toBe('normal');
  });
  it('collector restart and stop events', () => {
    const e = engineWith(sys());
    e.events(
      [
        { id: 1, time: T0, kind: 'watchdog_restart' },
        { id: 2, time: T0, kind: 'service_stop' },
      ],
      T0,
    );
    expect(e.snapshot('sys.collector_restarted||on')).toMatchObject({
      state: 'rtn_unacked',
      priority: 'info',
    });
    expect(e.snapshot('sys.collector_stopped||on')?.state).toBe('rtn_unacked');
  });
  it('F-12a: line_down raises one alarm per connection and line_restored clears it', () => {
    const e = engineWith(sys());
    const down = { id: 1, time: T0, kind: 'line_down', detail: { connection: 'gw1' } };
    expect(transitions(e.events([down], T0))).toEqual(['pickup']);
    expect(e.snapshot('sys.line_down|gw1|on')).toMatchObject({
      state: 'active_unacked',
      priority: 'high',
      deviceId: 'gw1',
    });
    // a second line is its own alarm; a repeated event is ignored
    expect(
      transitions(
        e.events([down, { id: 2, time: T0, kind: 'line_down', detail: { connection: 'gw2' } }], T0),
      ),
    ).toEqual(['pickup']);
    expect(e.snapshot('sys.line_down|gw2|on')?.state).toBe('active_unacked');
    // the line returns: that alarm clears (return to normal, still to acknowledge); the other stays
    const up = { id: 3, time: T0 + 5 * S, kind: 'line_restored', detail: { connection: 'gw1' } };
    expect(transitions(e.events([up], T0 + 5 * S))).toEqual(['dropout']);
    expect(e.snapshot('sys.line_down|gw1|on')?.state).toBe('rtn_unacked');
    expect(e.snapshot('sys.line_down|gw2|on')?.state).toBe('active_unacked');
  });
  describe('F-12a: a down line folds the communication-lost alarms of its meters', () => {
    const down = (id: number, t: number, conn = 'gw1', devices = ['m1', 'm2']) => ({
      id,
      time: t,
      kind: 'line_down',
      detail: { connection: conn, devices },
    });
    const up = (id: number, t: number, conn = 'gw1') => ({
      id,
      time: t,
      kind: 'line_restored',
      detail: { connection: conn },
    });
    const offline = (e: ReturnType<typeof engineWith>, dev: string, t: number) => {
      e.deviceStatus(dev, true, T0);
      e.deviceStatus(dev, false, t);
    };
    it('an active meter alarm is suppressed, new ones are not raised, both return with the line', () => {
      const e = engineWith(sys());
      offline(e, 'm1', T0 + S);
      e.tick(T0 + 20 * S);
      expect(e.snapshot('sys.comm_lost|m1|on')?.state).toBe('active_unacked');
      expect(e.counts().high).toBe(1);

      // the line goes down: m1's alarm is folded into the line alarm (suppress transition), m2 never raises
      const o = e.events([down(1, T0 + 21 * S)], T0 + 21 * S);
      expect(transitions(o)).toEqual(['pickup', 'suppress']);
      expect(e.snapshot('sys.comm_lost|m1|on')?.suppressed).toBe(true);
      expect(e.counts().high).toBe(1); // the line alarm only
      e.deviceStatus('m2', false, T0 + 22 * S);
      e.tick(T0 + 60 * S);
      expect(e.snapshot('sys.comm_lost|m2|on')).toBeUndefined();

      // the line comes back while both meters are still offline: the normal meter alarms count again
      const r = e.events([up(2, T0 + 70 * S)], T0 + 70 * S);
      expect(transitions(r)).toEqual(['dropout', 'unsuppress']);
      expect(e.snapshot('sys.comm_lost|m1|on')?.suppressed).toBe(false);
      e.tick(T0 + 71 * S);
      e.tick(T0 + 90 * S);
      expect(e.snapshot('sys.comm_lost|m2|on')?.state).toBe('active_unacked');
      expect(e.counts().high).toBe(3); // two meter alarms and the line alarm that is cleared but not yet acknowledged
    });
    it('a meter that answers again ends the line alarm even when line_restored was lost', () => {
      const e = engineWith(sys());
      e.events([down(1, T0)], T0);
      expect(e.snapshot('sys.line_down|gw1|on')?.state).toBe('active_unacked');
      e.deviceStatus('m2', true, T0 + 5 * S);
      expect(e.snapshot('sys.line_down|gw1|on')?.state).toBe('rtn_unacked');
    });
    it('the same meters under a new connection name replace the old line', () => {
      const e = engineWith(sys());
      e.events([down(1, T0, 'old')], T0);
      e.events([down(2, T0 + S, 'new')], T0 + S);
      expect(e.snapshot('sys.line_down|old|on')?.state).toBe('rtn_unacked');
      expect(e.snapshot('sys.line_down|new|on')?.state).toBe('active_unacked');
    });
    it('reconcile ends the alarm of a removed connection and an alarm with no known line (API restart)', () => {
      const e = engineWith(sys());
      e.events([down(1, T0)], T0);
      // m1 and m2 no longer exist
      expect(transitions(e.reconcileLines(new Set(['x']), T0 + S))).toEqual(['dropout']);
      expect(e.snapshot('sys.line_down|gw1|on')?.state).toBe('rtn_unacked');
      // a restored (stored) alarm whose line is unknown to the engine
      const a = engineWith(sys());
      a.events([down(1, T0)], T0);
      const snaps = a.snapshots();
      const b = engineWith(sys());
      b.restore(snaps, T0 + S);
      expect(b.snapshot('sys.line_down|gw1|on')?.state).toBe('active_unacked');
      expect(transitions(b.reconcileLines(new Set(['m1', 'm2']), T0 + 2 * S))).toEqual(['dropout']);
      // the same restore followed by the replayed events keeps the alarm only while the line is down
      const c = engineWith(sys());
      c.restore(snaps, T0 + S);
      c.events([down(1, T0), up(2, T0 + 3 * S)], T0 + 4 * S);
      expect(c.reconcileLines(new Set(['m1', 'm2']), T0 + 4 * S).commands).toEqual([]);
      expect(c.snapshot('sys.line_down|gw1|on')?.state).toBe('rtn_unacked');
      const f = engineWith(sys());
      f.restore(snaps, T0 + S);
      f.events([down(1, T0)], T0 + 4 * S);
      f.reconcileLines(new Set(['m1', 'm2']), T0 + 4 * S);
      expect(f.snapshot('sys.line_down|gw1|on')?.state).toBe('active_unacked');
    });
  });
  describe('F-12a: a collector restart while the line is down', () => {
    const detail = { connection: 'gw1', devices: ['m1', 'm2'] };
    it('keeps the line alarm and the folded meters, no meter alarm, until line_down or the time limit', () => {
      const e = engineWith(sys());
      e.deviceStatus('m1', false, T0);
      e.deviceStatus('m2', false, T0);
      e.events([{ id: 1, time: T0, kind: 'line_down', detail }], T0);
      // the collector restarts: "not down" with start=true is unknown, not a restore
      const o = e.events(
        [
          {
            id: 2,
            time: T0 + 10 * S,
            kind: 'line_restored',
            detail: { connection: 'gw1', start: true },
          },
        ],
        T0 + 10 * S,
      );
      expect(transitions(o)).toEqual([]);
      for (let t = 11; t <= 100; t += 1) expect(transitions(e.tick(T0 + t * S))).toEqual([]);
      expect(e.snapshot('sys.line_down|gw1|on')?.state).toBe('active_unacked');
      expect(e.snapshot('sys.comm_lost|m1|on')?.state ?? 'normal').toBe('normal');
      expect(e.snapshot('sys.comm_lost|m2|on')?.state ?? 'normal').toBe('normal');
      // the collector confirms: still one alarm, nothing new
      expect(
        transitions(
          e.events([{ id: 3, time: T0 + 60 * S, kind: 'line_down', detail }], T0 + 100 * S),
        ),
      ).toEqual([]);
      // and the time limit no longer applies to it
      expect(transitions(e.tick(T0 + 600 * S))).toEqual([]);
      expect(e.snapshot('sys.line_down|gw1|on')?.state).toBe('active_unacked');
    });
    it('ends the line alarm when no line_down follows within the limit, and meters then alarm normally', () => {
      const e = engineWith(sys());
      e.deviceStatus('m1', false, T0);
      e.events([{ id: 1, time: T0, kind: 'line_down', detail }], T0);
      e.events(
        [
          {
            id: 2,
            time: T0 + S,
            kind: 'line_restored',
            detail: { connection: 'gw1', start: true },
          },
        ],
        T0 + S,
      );
      expect(transitions(e.tick(T0 + 100 * S))).toEqual([]);
      const o = e.tick(T0 + 181 * S);
      expect(transitions(o)).toEqual(['dropout']);
      expect(e.snapshot('sys.line_down|gw1|on')?.state).toBe('rtn_unacked');
      expect(e.snapshot('sys.comm_lost|m1|on')?.suppressed).toBe(false);
    });
    it('a meter answering ends the line alarm at once', () => {
      const e = engineWith(sys());
      e.events([{ id: 1, time: T0, kind: 'line_down', detail }], T0);
      e.events(
        [
          {
            id: 2,
            time: T0 + S,
            kind: 'line_restored',
            detail: { connection: 'gw1', start: true },
          },
        ],
        T0 + S,
      );
      e.deviceStatus('m1', true, T0 + 5 * S);
      expect(e.snapshot('sys.line_down|gw1|on')?.state).toBe('rtn_unacked');
    });
    it('a partial overlap is not a rename: the first line stays down and its meters stay folded', () => {
      const e = engineWith(sys());
      e.deviceStatus('m1', false, T0);
      e.events(
        [
          {
            id: 1,
            time: T0,
            kind: 'line_down',
            detail: { connection: 'X', devices: ['m1', 'm2'] },
          },
        ],
        T0,
      );
      e.events(
        [
          {
            id: 2,
            time: T0 + S,
            kind: 'line_down',
            detail: { connection: 'Y', devices: ['m2', 'm3'] },
          },
        ],
        T0 + S,
      );
      expect(e.snapshot('sys.line_down|X|on')?.state).toBe('active_unacked');
      expect(e.snapshot('sys.line_down|Y|on')?.state).toBe('active_unacked');
      e.tick(T0 + 60 * S);
      expect(e.snapshot('sys.comm_lost|m1|on')?.state ?? 'normal').toBe('normal');
    });
    it('data-health alarms of the meters of a down line are folded too (answer 99)', () => {
      const e = engineWith(sys());
      // m1 already has a data-health alarm when the line goes down: it is suppressed, with the audit entry
      expect(transitions(e.dataHealth([{ deviceId: 'm1', pct: 50 }], T0))).toEqual(['pickup']);
      const o = e.events([{ id: 1, time: T0 + S, kind: 'line_down', detail }], T0 + S);
      expect(transitions(o)).toEqual(['pickup', 'suppress']);
      expect(e.snapshot('sys.data_health|m1|on')?.suppressed).toBe(true);
      // m2's health falls while the line is down: no alarm
      e.dataHealth([{ deviceId: 'm2', pct: 10 }], T0 + 400 * S);
      expect(e.snapshot('sys.data_health|m2|on')?.state ?? 'normal').toBe('normal');
      // the line is back: they count again (m2's last known health is re-evaluated)
      const r = e.events(
        [{ id: 2, time: T0 + 500 * S, kind: 'line_restored', detail: { connection: 'gw1' } }],
        T0 + 500 * S,
      );
      // G3: the line alarm ends; the two low-health meters stay folded, as ONE data-gap record of the line
      // the record arrives already answered: no acknowledgement of its own (owner, 2026-12-18)
      expect(transitions(r)).toEqual(['dropout', 'pickup', 'ack']);
      expect(e.snapshot('sys.data_health|m1|on')?.suppressed).toBe(true);
      expect(e.snapshot('sys.data_health|m2|on')?.state ?? 'normal').toBe('normal');
      expect(e.snapshot('sys.line_gap|gw1|on')?.ruleName).toBe(
        'Data gap after line outage: 2 meters, 8 min',
      );
    });
    it('PROBE1: a restart whose start reports leave a line out ends it and unfolds its meters', () => {
      const e = engineWith(sys());
      e.deviceStatus('m1', false, T0);
      e.deviceStatus('m2', false, T0);
      e.events(
        [
          {
            id: 1,
            time: T0,
            kind: 'line_down',
            detail: { connection: 'X', devices: ['m1', 'm2'] },
          },
        ],
        T0,
      );
      const start = (id: number, t: number, c: string) =>
        e.events(
          [{ id, time: t, kind: 'line_restored', detail: { connection: c, start: true } }],
          t,
        );
      start(2, T0 + 10 * S, 'Y');
      start(3, T0 + 12 * S, 'Z');
      // the burst may still be coming: nothing yet
      expect(transitions(e.tick(T0 + 30 * S))).toEqual([]);
      expect(e.snapshot('sys.line_down|X|on')?.state).toBe('active_unacked');
      // the burst is over and X sent no start report: X no longer exists
      expect(transitions(e.tick(T0 + 75 * S))).toEqual(['dropout']);
      e.tick(T0 + 76 * S);
      e.tick(T0 + 95 * S);
      expect(e.snapshot('sys.comm_lost|m1|on')?.state).toBe('active_unacked');
      expect(e.snapshot('sys.comm_lost|m2|on')?.state).toBe('active_unacked');
    });
    it('a line that did send its own start report within the window is kept', () => {
      const e = engineWith(sys());
      e.events([{ id: 1, time: T0, kind: 'line_down', detail }], T0);
      e.events(
        [
          {
            id: 2,
            time: T0 + 10 * S,
            kind: 'line_restored',
            detail: { connection: 'Y', start: true },
          },
        ],
        T0 + 10 * S,
      );
      e.events(
        [
          {
            id: 3,
            time: T0 + 40 * S,
            kind: 'line_restored',
            detail: { connection: 'gw1', start: true },
          },
        ],
        T0 + 40 * S,
      );
      expect(transitions(e.tick(T0 + 120 * S))).toEqual([]);
      expect(e.snapshot('sys.line_down|gw1|on')?.state).toBe('active_unacked');
    });
    it('live grace is measured from the start report, not from when it was processed (A3b)', () => {
      const e = engineWith(sys());
      e.events([{ id: 1, time: T0, kind: 'line_down', detail }], T0);
      // the event poll only sees the start report 170 s after it was written
      e.events(
        [
          {
            id: 2,
            time: T0 + S,
            kind: 'line_restored',
            detail: { connection: 'gw1', start: true },
          },
        ],
        T0 + 170 * S,
      );
      expect(transitions(e.tick(T0 + 170 * S))).toEqual([]);
      expect(transitions(e.tick(T0 + 182 * S))).toEqual(['dropout']);
    });
    it('N6: a start burst from before the line went down says nothing about it', () => {
      const e = engineWith(sys());
      e.events(
        [{ id: 1, time: T0, kind: 'line_restored', detail: { connection: 'Y', start: true } }],
        T0,
      );
      e.events([{ id: 2, time: T0 + 100 * S, kind: 'line_down', detail }], T0 + 100 * S);
      expect(transitions(e.tick(T0 + 200 * S))).toEqual([]);
      expect(e.snapshot('sys.line_down|gw1|on')?.state).toBe('active_unacked');
    });
    it('applyLine up ends an open alarm and raises nothing when there is none', () => {
      const e = engineWith(sys());
      e.events([{ id: 1, time: T0, kind: 'line_down', detail }], T0);
      expect(transitions(e.applyLine('gw1', { kind: 'up' }, T0 + S, T0 + S))).toEqual(['dropout']);
      expect(e.snapshot('sys.line_down|gw1|on')?.state).toBe('rtn_unacked');
      const n = engineWith(sys());
      expect(transitions(n.applyLine('gw1', { kind: 'up' }, T0, T0))).toEqual([]);
      expect(n.snapshot('sys.line_down|gw1|on')).toBeUndefined();
    });
    it('the grace period counts from the start report, not from when the API started', () => {
      const e = engineWith(sys());
      e.events([{ id: 1, time: T0, kind: 'line_down', detail }], T0);
      // API starts 170 s later and finds a start report from 1 s after the outage began
      e.applyLine('gw1', { kind: 'unknown', devices: ['m1', 'm2'] }, T0 + S, T0 + 170 * S);
      expect(transitions(e.tick(T0 + 170 * S))).toEqual([]);
      expect(transitions(e.tick(T0 + 182 * S))).toEqual(['dropout']);
    });
    it('a start report for a line with no open alarm raises nothing', () => {
      const e = engineWith(sys());
      expect(
        transitions(
          e.events(
            [
              {
                id: 1,
                time: T0,
                kind: 'line_restored',
                detail: { connection: 'gw1', start: true },
              },
            ],
            T0,
          ),
        ),
      ).toEqual([]);
      expect(transitions(e.tick(T0 + 400 * S))).toEqual([]);
    });
  });
  it('F-12a: line events without a connection id raise nothing', () => {
    const e = engineWith(sys());
    expect(
      transitions(
        e.events(
          [
            { id: 1, time: T0, kind: 'line_down' },
            { id: 2, time: T0, kind: 'line_down', detail: {} },
            { id: 3, time: T0, kind: 'line_down', detail: { connection: 5 } },
          ],
          T0,
        ),
      ),
    ).toEqual([]);
  });
  it('M6: a p_dmd_peak drop of more than 50 % records a demand_peak_reset info alarm', () => {
    const e = engineWith(sys());
    e.ingest([d('m1', 'p_dmd_peak', 400)], T0);
    expect(transitions(e.ingest([d('m1', 'p_dmd_peak', 250)], T0 + S))).toEqual([]);
    expect(transitions(e.ingest([d('m1', 'p_dmd_peak', 100)], T0 + 2 * S))).toEqual([
      'pickup',
      'dropout',
    ]);
    expect(e.snapshot('sys.demand_peak_reset|m1|on')).toMatchObject({
      priority: 'info',
      state: 'rtn_unacked',
    });
    // a bad-quality sample never counts as a reset
    expect(transitions(e.ingest([d('m1', 'p_dmd_peak', 0, 2)], T0 + 3 * S))).toEqual([]);
  });
  it('engine paused and write failures raise system alarms', () => {
    const e = engineWith(sys());
    expect(transitions(e.setEnginePaused(true, T0))).toEqual(['pickup']);
    expect(transitions(e.setWriteFailures(true, T0, 3))).toEqual(['pickup']);
    expect(e.snapshot('sys.write_failures||on')?.lastValue).toBe(3);
    expect(transitions(e.setEnginePaused(false, T0 + S))).toEqual(['dropout']);
  });
  it('system alarms are not correlated into incidents', () => {
    const e = engineWith(sys());
    expect(incidents(e.events([{ id: 1, time: T0, kind: 'watchdog_restart' }], T0))).toEqual([]);
  });
});

describe('F-12a: the data gap after a line outage is one record (owner answer G3)', () => {
  const ids = Array.from({ length: 12 }, (_, i) => `m${i + 1}`);
  const onLine = ids.slice(0, 10);
  const MIN = 60 * S;
  const mk = () => engineWith(buildSystemRules({ siteId: 's1', allDeviceIds: ids }));
  const lineDown = {
    id: 1,
    time: T0,
    kind: 'line_down',
    detail: { connection: 'gw1', devices: onLine },
  };
  const lineUp = (at: number) => ({
    id: 2,
    time: at,
    kind: 'line_restored',
    detail: { connection: 'gw1' },
  });
  const low = (devs: string[], pct = 40) => devs.map((deviceId) => ({ deviceId, pct }));
  /** a 12 min outage of 10 meters; every meter of the site (also m11, m12) has a low hour at the restore */
  const outage = () => {
    const e = mk();
    e.dataHealth(low(ids), T0 - 10 * MIN); // every meter already has a data-health alarm: they are folded when the line goes down
    e.events([lineDown], T0);
    e.dataHealth(low(ids), T0 + 6 * MIN);
    e.events([lineUp(T0 + 12 * MIN)], T0 + 12 * MIN);
    return e;
  };
  const visibleHealth = (e: ReturnType<typeof mk>) =>
    e
      .snapshots()
      .filter((x) => x.ruleId === 'sys.data_health' && x.state !== 'normal' && !x.suppressed)
      .map((x) => x.deviceId)
      .sort();

  it('10 meters, 12 min: exactly one visible record, the per-meter alarms stay folded', () => {
    const e = outage();
    const gap = e.snapshots().filter((x) => x.ruleId === 'sys.line_gap' && x.state !== 'normal');
    expect(gap).toHaveLength(1);
    expect(gap[0]!.ruleName).toBe('Data gap after line outage: 10 meters, 12 min');
    expect(gap[0]!.lastValue).toBe(10);
    // m11 and m12 are not on the line: their low hours are not explained by it and stay visible
    expect(visibleHealth(e)).toEqual(['m11', 'm12']);
    // a later result keeps the record and its text
    e.dataHealth(low(ids, 30), T0 + 17 * MIN);
    expect(e.snapshot('sys.line_gap|gw1|on')?.ruleName).toBe(
      'Data gap after line outage: 10 meters, 12 min',
    );
  });

  it('counts only the meters whose health is low; the text follows the count', () => {
    const e = outage();
    e.dataHealth([...low(onLine.slice(0, 7), 95), ...low(onLine.slice(7))], T0 + 17 * MIN);
    expect(e.snapshot('sys.line_gap|gw1|on')?.ruleName).toBe(
      'Data gap after line outage: 3 meters, 12 min',
    );
    e.dataHealth(low(onLine, 95), T0 + 22 * MIN);
    expect(e.snapshot('sys.line_gap|gw1|on')?.state).toBe('normal');
  });

  it('after the health window the gap is no longer explained by the outage', () => {
    const e = outage();
    e.tick(T0 + 12 * MIN + 66 * MIN);
    expect(e.snapshot('sys.line_gap|gw1|on')?.state).toBe('normal');
    e.dataHealth(low(onLine), T0 + 12 * MIN + 67 * MIN);
    expect(visibleHealth(e)).toEqual([...ids].sort());
  });

  it('a new outage replaces the old gap record', () => {
    const e = outage();
    e.events([{ ...lineDown, id: 3, time: T0 + 20 * MIN }], T0 + 20 * MIN);
    expect(e.snapshot('sys.line_gap|gw1|on')?.state).toBe('normal');
    expect(e.snapshot('sys.line_down|gw1|on')?.state).toBe('active_unacked');
  });

  it('a restart keeps the fold: the stored suppressed flag is kept and the gap record is rebuilt', () => {
    const e = outage();
    const stored = e.snapshots();
    const e2 = mk();
    e2.restore(stored, T0 + 13 * MIN);
    const o = e2.applyGap('gw1', onLine, T0, T0 + 12 * MIN, T0 + 13 * MIN);
    expect(transitions(o)).toEqual([]);
    expect(transitions(e2.reindexSuppression(T0 + 13 * MIN))).toEqual([]);
    expect(visibleHealth(e2)).toEqual(['m11', 'm12']);
    expect(e2.snapshot('sys.line_gap|gw1|on')?.ruleName).toBe(
      'Data gap after line outage: 10 meters, 12 min',
    );
    // without the rebuilt gap the stored flags no longer hold and the alarms are shown again (the guard the rebuild is for)
    const e3 = mk();
    e3.restore(stored, T0 + 13 * MIN);
    expect(transitions(e3.reindexSuppression(T0 + 13 * MIN))).toContain('unsuppress');
  });

  it('a stored open gap record whose 65 minutes ran out while the API was down ends at the start', () => {
    const e = outage();
    const stored = e.snapshots();
    const e2 = mk();
    e2.restore(stored, T0 + 100 * MIN);
    // the rebuild skips an expired gap, so nothing holds the stored record
    expect(transitions(e2.applyGap('gw1', onLine, T0, T0 + 12 * MIN, T0 + 100 * MIN))).toEqual([]);
    expect(e2.snapshot('sys.line_gap|gw1|on')?.state).toBe('active_acked');
    e2.reconcileLines(new Set(ids), T0 + 100 * MIN);
    expect(e2.snapshot('sys.line_gap|gw1|on')?.state).toBe('normal');
  });

  it('a new outage during a gap does not flicker the meters', () => {
    const e = outage();
    const o = e.events([{ ...lineDown, id: 3, time: T0 + 20 * MIN }], T0 + 20 * MIN);
    // no per-meter pick-up, no unsuppress: the meters go from the gap fold back into the line fold
    expect(transitions(o).filter((k) => k === 'pickup')).toEqual(['pickup']); // the line alarm only
    expect(transitions(o)).not.toContain('unsuppress');
    expect(transitions(o)).not.toContain('suppress');
    expect(visibleHealth(e)).toEqual(['m11', 'm12']);
  });

  it('the minutes are counted from the first line_down of an outage a collector restart interrupted (M12)', () => {
    const e = mk();
    e.events([lineDown], T0);
    e.events(
      [
        {
          id: 5,
          time: T0 + 5 * MIN,
          kind: 'line_restored',
          detail: { connection: 'gw1', start: true },
        },
      ],
      T0 + 5 * MIN,
    );
    e.events([{ ...lineDown, id: 6, time: T0 + 6 * MIN }], T0 + 6 * MIN);
    e.dataHealth(low(ids), T0 + 7 * MIN);
    e.events([lineUp(T0 + 12 * MIN)], T0 + 12 * MIN);
    expect(e.snapshot('sys.line_gap|gw1|on')?.ruleName).toBe(
      'Data gap after line outage: 10 meters, 12 min',
    );
  });

  it('a disabled data-gap rule does not hide the meters data-health alarms', () => {
    const rules = buildSystemRules({
      siteId: 's1',
      allDeviceIds: ids,
      overrides: [{ ruleId: SYSTEM_RULE_IDS.lineGap, enabled: false }],
    });
    const e = engineWith(rules);
    e.events([lineDown], T0);
    e.dataHealth(low(ids), T0 + 6 * MIN);
    e.events([lineUp(T0 + 12 * MIN)], T0 + 12 * MIN);
    expect(visibleHealth(e)).toEqual([...ids].sort());
    expect(e.snapshot('sys.line_gap|gw1|on')).toBeUndefined();
  });

  it('M10: the stored record text follows the count (an update is stored)', () => {
    const e = outage();
    const o = e.dataHealth(
      [...low(onLine.slice(0, 7), 95), ...low(onLine.slice(7))],
      T0 + 17 * MIN,
    );
    const names = upserts(o)
      .filter((u) => u.instance.ruleId === 'sys.line_gap')
      .map((u) => u.instance.ruleName);
    expect(names).toContain('Data gap after line outage: 3 meters, 12 min');
  });

  it('M16: when the gap runs out, a meter that is still low shows at once', () => {
    const e = outage();
    e.tick(T0 + 12 * MIN + 66 * MIN);
    expect(visibleHealth(e)).toEqual([...ids].sort());
  });

  it('a meter coming online ends the line the same way and leaves the record', () => {
    const e = mk();
    e.events([lineDown], T0);
    e.dataHealth(low(ids), T0 + 6 * MIN);
    e.deviceStatus('m1', true, T0 + 12 * MIN);
    expect(e.snapshot('sys.line_gap|gw1|on')?.ruleName).toBe(
      'Data gap after line outage: 10 meters, 12 min',
    );
  });

  it('a renamed or removed line (not a restore) leaves no gap record', () => {
    const e = mk();
    e.events([lineDown], T0);
    e.dataHealth(low(ids), T0 + 6 * MIN);
    e.events(
      [{ ...lineDown, id: 3, time: T0 + 7 * MIN, detail: { connection: 'gw2', devices: onLine } }],
      T0 + 7 * MIN,
    );
    expect(e.snapshot('sys.line_gap|gw1|on')).toBeUndefined();
  });
});
