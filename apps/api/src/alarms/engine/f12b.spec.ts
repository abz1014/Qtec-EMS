import { buildSystemRules, SYSTEM_RULE_IDS, type SystemRuleInput } from './system-rules';
import { engineWith, S, T0, transitions } from './testkit';

/** F-12b: the follow-ups to the collector offline rules and the line or gateway alarm. */

const MIN = 60 * S;
/** A whole minute, so the data-health window edges are exact. */
const B = Math.ceil(T0 / MIN) * MIN;
const ids = ['m1', 'm2', 'm3'];

const rules = (overrides: SystemRuleInput['overrides'] = []) =>
  buildSystemRules({ siteId: 's1', allDeviceIds: ids, overrides });
const mk = (overrides: SystemRuleInput['overrides'] = []) => engineWith(rules(overrides), B);
type Engine = ReturnType<typeof mk>;

const down = (t: number, id = 1, devices = ids) => ({
  id,
  time: t,
  kind: 'line_down',
  detail: { connection: 'gw1', devices },
});
const up = (t: number, id = 2) => ({
  id,
  time: t,
  kind: 'line_restored',
  detail: { connection: 'gw1' },
});
const meterEvent = (kind: string, deviceId: string, t: number, id: number) => ({
  id,
  time: t,
  kind,
  deviceId,
});
const health = (devs: string[], pct: number) => devs.map((deviceId) => ({ deviceId, pct }));
const gap = (e: Engine) => e.snapshot('sys.line_gap|gw1|on');
const meters = (e: Engine) =>
  gap(e)?.extra?.['meters'] as { deviceId: string; minutes: number | null }[];
const visibleHealth = (e: Engine) =>
  e
    .snapshots()
    .filter((x) => x.ruleId === 'sys.data_health' && x.state !== 'normal' && !x.suppressed)
    .map((x) => x.deviceId)
    .sort();

/** All three meters offline, the line down from B, back at B + 12 min, with a low hour. */
const outage = (overrides: SystemRuleInput['overrides'] = []) => {
  const e = mk(overrides);
  for (const m of ids) {
    e.deviceStatus(m, true, B - MIN);
    e.deviceStatus(m, false, B - 10 * S);
  }
  e.events([down(B)], B);
  e.dataHealth(health(ids, 40), B + 6 * MIN);
  e.events([up(B + 12 * MIN)], B + 12 * MIN);
  return e;
};

describe('F-12b: the data-gap record is informational', () => {
  it('is Low, needs no acknowledgement and is in no badge count', () => {
    const e = outage();
    expect(gap(e)).toMatchObject({ priority: 'low', state: 'active_acked' });
    const c = e.counts();
    expect(c.low).toBe(0);
    // only the line alarm (cleared, still to acknowledge) is unacknowledged
    expect(c.unacked).toBe(1);
    // it ends without ever asking for an acknowledgement
    e.tick(B + 12 * MIN + 66 * MIN);
    expect(gap(e)?.state).toBe('normal');
  });

  it('a stored record that still asks for an acknowledgement is answered at the start', () => {
    const e = mk();
    e.restore(
      [
        {
          ruleId: SYSTEM_RULE_IDS.lineGap,
          deviceId: 'gw1',
          level: 'on',
          state: 'active_unacked',
          occurrences: 1,
        },
      ],
      B,
    );
    const o = e.reconcileLines(new Set(ids), B);
    expect(transitions(o)).toContain('ack');
    expect(gap(e)?.state).toBe('normal');
  });
});

describe('F-12b: each meter of the record has its own gap', () => {
  it('lists every meter with the time it took to answer; one not back yet has none', () => {
    const e = mk();
    e.events([down(B)], B);
    e.deviceStatus('m1', true, B + 12 * MIN); // ends the line: m1 is back
    e.dataHealth(health(ids, 40), B + 13 * MIN);
    expect(meters(e)).toEqual([
      { deviceId: 'm1', minutes: 12 },
      { deviceId: 'm2', minutes: null },
      { deviceId: 'm3', minutes: null },
    ]);
    const o = e.deviceStatus('m2', true, B + 15 * MIN);
    expect(o.frames.some((f) => f.type === 'alarm' && f.transition === 'update')).toBe(true);
    // the collector's own event is used when it comes first (or the status was missed)
    e.events([meterEvent('comm_restored', 'm3', B + 20 * MIN, 9)], B + 20 * MIN);
    expect(meters(e).map((m) => m.minutes)).toEqual([12, 15, 20]);
  });
});

describe('F-12b: the start and end of a meter in the record', () => {
  it('a meter that failed before the rest of the line counts from its own loss', () => {
    const e = mk();
    for (const m of ids) e.deviceStatus(m, true, B - 50 * MIN);
    e.deviceStatus('m1', false, B - 40 * MIN);
    e.deviceStatus('m2', false, B - 10 * S);
    e.events([down(B)], B);
    e.events([up(B + 12 * MIN)], B + 12 * MIN);
    e.deviceStatus('m1', true, B + 12 * MIN);
    e.deviceStatus('m2', true, B + 12 * MIN);
    e.dataHealth(health(ids, 40), B + 13 * MIN);
    expect(meters(e).map((m) => m.minutes)).toEqual([52, 12, null]);
  });

  it('a loss that ended before the outage does not count, nor does a return before it', () => {
    const e = mk();
    e.events(
      [
        meterEvent('comm_fail', 'm1', B - 40 * MIN, 20),
        meterEvent('comm_restored', 'm1', B - 30 * MIN, 21),
      ],
      B,
    );
    e.events([down(B)], B);
    e.events([up(B + 12 * MIN)], B + 12 * MIN);
    e.dataHealth(health(ids, 40), B + 13 * MIN);
    expect(meters(e)[0]).toEqual({ deviceId: 'm1', minutes: null });
  });

  it('the collector events win over a live status that arrived before them', () => {
    const e = mk();
    e.applyGap('gw1', ids, B, B + 12 * MIN, B + 30 * MIN);
    e.deviceStatus('m1', true, B + 30 * MIN);
    e.events([meterEvent('comm_restored', 'm1', B + 12 * MIN, 30)], B + 30 * MIN);
    e.dataHealth(health(ids, 40), B + 31 * MIN);
    expect(meters(e)[0]).toEqual({ deviceId: 'm1', minutes: 12 });
    // ...and a loss they report after that return releases the meter, whatever live status said first
    e.events([meterEvent('comm_fail', 'm1', B + 20 * MIN, 31)], B + 32 * MIN);
    expect(visibleHealth(e)).toEqual(['m1']);
  });

  it('keeps the start of an early loss after the status log no longer holds it', () => {
    const e = mk();
    for (const m of ids) e.deviceStatus(m, true, B - 50 * MIN);
    e.deviceStatus('m1', false, B - 40 * MIN);
    e.events([down(B)], B);
    e.events([up(B + 12 * MIN)], B + 12 * MIN);
    e.deviceStatus('m1', true, B + 12 * MIN);
    let t = B + 14 * MIN;
    for (let i = 0; i < 150; i++) {
      e.deviceStatus('m1', false, (t += 5 * S));
      e.deviceStatus('m1', true, (t += 5 * S));
    }
    e.dataHealth(health(ids, 40), t + MIN);
    expect(meters(e)[0]).toEqual({ deviceId: 'm1', minutes: 52 });
  });

  it('a released meter is not counted in the record', () => {
    const e = outage();
    for (const m of ids) e.deviceStatus(m, true, B + 12 * MIN);
    e.dataHealth(health(['m1'], 95), B + 72 * MIN);
    e.dataHealth(health(ids, 40), B + 73 * MIN);
    expect(gap(e)?.ruleName).toBe('Data gap after line outage: 2 meters, 12 min');
  });

  it('a meter that is offline has no good hour', () => {
    const e = outage();
    e.deviceStatus('m1', true, B + 12 * MIN);
    e.deviceStatus('m1', false, B + 72 * MIN - S);
    e.dataHealth(health(['m1'], 95), B + 72 * MIN);
    // (lost for too short a time to leave on that account)
    e.dataHealth(health(['m1'], 40), B + 72 * MIN + 30 * S);
    expect(visibleHealth(e)).toEqual([]);
  });
});

describe('F-12b leftovers: releases and gap times', () => {
  const released = (e: Engine) =>
    (e as unknown as { gaps: Map<string, { released: Set<string> }> }).gaps.get('gw1')!.released;
  const back = () => {
    const e = outage();
    for (const m of ids) e.deviceStatus(m, true, B + 12 * MIN);
    return e;
  };

  it('nothing is released while the stream is down, nor on the time it was down', () => {
    const e = back();
    e.deviceStatus('m1', false, B + 20 * MIN);
    e.setUpstream(false, B + 20 * MIN + S);
    e.tick(B + 30 * MIN);
    expect(visibleHealth(e)).toEqual([]);
    e.setUpstream(true, B + 30 * MIN);
    e.tick(B + 30 * MIN + 74 * S);
    expect(visibleHealth(e)).toEqual([]);
    e.tick(B + 30 * MIN + 75 * S);
    expect(visibleHealth(e)).toEqual(['m1']);
  });

  it('a loss that ended during the break is not measured over the break', () => {
    const e = back();
    e.deviceStatus('m1', false, B + 20 * MIN);
    e.setUpstream(false, B + 20 * MIN + S);
    e.setUpstream(true, B + 30 * MIN);
    e.deviceStatus('m1', true, B + 30 * MIN);
    e.tick(B + 35 * MIN);
    expect(released(e).size).toBe(0);
  });

  it('a meter of a line that is down under another name is not released', () => {
    const e = back();
    e.events(
      [down(B + 20 * MIN, 30, ['m1', 'm2'])].map((x) => ({
        ...x,
        detail: { connection: 'gw2', devices: ['m1', 'm2'] },
      })),
      B + 20 * MIN,
    );
    for (const m of ['m1', 'm2']) e.deviceStatus(m, false, B + 20 * MIN);
    e.tick(B + 25 * MIN);
    expect(released(e).size).toBe(0);
  });

  it('a loss that was over before the outage does not set the start', () => {
    const e = mk();
    e.events(
      [
        meterEvent('comm_fail', 'm1', B - 40 * MIN, 40),
        meterEvent('comm_restored', 'm1', B - 30 * MIN, 41),
      ],
      B,
    );
    e.events([down(B)], B);
    e.events([up(B + 12 * MIN)], B + 12 * MIN);
    e.deviceStatus('m1', true, B + 12 * MIN);
    e.dataHealth(health(ids, 40), B + 13 * MIN);
    expect(meters(e)[0]).toEqual({ deviceId: 'm1', minutes: 12 });
  });

  it('a flapping meter keeps the gap it had', () => {
    const e = back();
    e.dataHealth(health(ids, 40), B + 13 * MIN);
    let t = B + 14 * MIN;
    for (let i = 0; i < 150; i++) {
      e.deviceStatus('m1', false, (t += 5 * S));
      e.events([meterEvent('comm_fail', 'm1', t, 1000 + 2 * i)], t);
      e.deviceStatus('m1', true, (t += 5 * S));
      e.events([meterEvent('comm_restored', 'm1', t, 1001 + 2 * i)], t);
    }
    e.dataHealth(health(ids, 40), t);
    expect(meters(e)[0]).toEqual({ deviceId: 'm1', minutes: 12 });
  });

  it('keeps the gap when one replay after a restart holds more changes than the log', () => {
    const e = mk();
    e.applyGap('gw1', ids, B, B + 12 * MIN, B + 60 * MIN);
    const events = [meterEvent('comm_restored', 'm1', B + 12 * MIN, 500)];
    let t = B + 14 * MIN;
    for (let i = 0; i < 150; i++)
      events.push(
        meterEvent('comm_fail', 'm1', (t += 5 * S), 600 + 2 * i),
        meterEvent('comm_restored', 'm1', (t += 5 * S), 601 + 2 * i),
      );
    e.events(events, B + 60 * MIN);
    e.dataHealth(health(ids, 40), B + 61 * MIN);
    expect(meters(e)[0]).toEqual({ deviceId: 'm1', minutes: 12 });
  });
});

describe('F-12b: leaving the fold early', () => {
  // the meters answer at the restore, B + 12 min; the first whole hour after that ends at B + 72 min
  const back = () => {
    const e = outage();
    for (const m of ids) e.deviceStatus(m, true, B + 12 * MIN);
    return e;
  };

  it('not before a whole hour since the meter answered', () => {
    const e = back();
    e.dataHealth(health(['m1'], 95), B + 72 * MIN - S);
    e.dataHealth(health(['m1'], 40), B + 72 * MIN - S);
    expect(visibleHealth(e)).toEqual([]);
  });

  it('after a whole good hour the meter is on its own again, the others stay folded', () => {
    const e = back();
    e.dataHealth(health(['m1'], 90), B + 72 * MIN); // exactly the limit of the rule is good
    e.dataHealth(health(['m1', 'm2'], 40), B + 73 * MIN);
    expect(visibleHealth(e)).toEqual(['m1']);
  });

  it('a whole hour under the limit is not a good hour', () => {
    const e = back();
    e.dataHealth(health(['m1'], 89.9), B + 72 * MIN);
    expect(visibleHealth(e)).toEqual([]);
  });
});

describe('F-12b: offline again after the line came back', () => {
  it('raises its own alarms once it has been lost for longer than the message hold', () => {
    const e = outage();
    e.deviceStatus('m1', true, B + 12 * MIN);
    e.deviceStatus('m1', false, B + 20 * MIN);
    e.tick(B + 20 * MIN + 15 * S);
    expect(e.snapshot('sys.comm_lost|m1|on')).toMatchObject({
      state: 'active_unacked',
      suppressed: false,
    });
    // the communication-lost alarm speaks for itself; the data-health one waits out the 60 s hold
    e.tick(B + 20 * MIN + 74 * S);
    expect(visibleHealth(e)).toEqual([]);
    expect(transitions(e.tick(B + 20 * MIN + 75 * S))).toContain('pickup');
    expect(visibleHealth(e)).toEqual(['m1']);
  });

  it('a short loss, over before the hold, leaves the meter folded', () => {
    const e = outage();
    e.deviceStatus('m1', true, B + 12 * MIN);
    e.deviceStatus('m1', false, B + 20 * MIN);
    e.deviceStatus('m1', true, B + 21 * MIN);
    e.tick(B + 30 * MIN);
    expect(visibleHealth(e)).toEqual([]);
  });

  it('a lost live stream is not a lost meter', () => {
    const e = outage();
    for (const m of ids) e.deviceStatus(m, true, B + 12 * MIN);
    for (const m of ids) e.deviceStatus(m, false, B + 20 * MIN, true);
    e.setUpstream(false, B + 20 * MIN);
    e.tick(B + 25 * MIN);
    expect(visibleHealth(e)).toEqual([]);
    e.setUpstream(true, B + 26 * MIN);
    for (const m of ids) e.deviceStatus(m, true, B + 26 * MIN);
    e.tick(B + 30 * MIN);
    expect(visibleHealth(e)).toEqual([]);
    expect(meters(e).map((m) => m.minutes)).toEqual([12, 12, 12]);
  });

  it('a second outage of the same line raises no data-health alarm before its line event', () => {
    const e = outage();
    for (const m of ids) e.deviceStatus(m, true, B + 12 * MIN);
    for (const m of ids) e.deviceStatus(m, false, B + 20 * MIN);
    e.tick(B + 20 * MIN + 30 * S);
    expect(visibleHealth(e)).toEqual([]);
    e.events([down(B + 20 * MIN, 3)], B + 20 * MIN + 30 * S);
    e.tick(B + 25 * MIN);
    expect(visibleHealth(e)).toEqual([]);
  });

  it('a meter that has not answered since the outage is not "offline again"', () => {
    const e = outage();
    e.deviceStatus('m2', false, B + 20 * MIN);
    expect(visibleHealth(e)).toEqual([]);
  });

  it('the collector events say the same (restart, or a missed status)', () => {
    const e = outage();
    e.events([meterEvent('comm_restored', 'm1', B + 12 * MIN, 5)], B + 30 * MIN);
    e.events([meterEvent('comm_fail', 'm1', B + 20 * MIN, 6)], B + 30 * MIN);
    expect(visibleHealth(e)).toEqual(['m1']);
    // a comm_fail from before the meter came back changes nothing
    e.events([meterEvent('comm_restored', 'm2', B + 14 * MIN, 7)], B + 30 * MIN);
    e.events([meterEvent('comm_fail', 'm2', B + 13 * MIN, 8)], B + 30 * MIN);
    expect(visibleHealth(e)).toEqual(['m1']);
  });

  it('a new outage folds the meter again', () => {
    const e = outage();
    e.deviceStatus('m1', true, B + 12 * MIN);
    e.deviceStatus('m1', false, B + 20 * MIN);
    e.events([down(B + 30 * MIN, 3)], B + 30 * MIN);
    e.events([up(B + 33 * MIN, 4)], B + 33 * MIN);
    expect(visibleHealth(e)).toEqual([]);
    expect(gap(e)?.ruleName).toBe('Data gap after line outage: 3 meters, 3 min');
  });
});

describe('F-12a review follow-ups: re-evaluation after a fold', () => {
  it('setLine: a meter still offline when the line returns alarms with no new status', () => {
    const e = mk();
    for (const m of ids) e.deviceStatus(m, true, B);
    e.events([down(B + S)], B + S);
    for (const m of ids) e.deviceStatus(m, false, B + 2 * S);
    e.events([up(B + MIN)], B + MIN);
    e.tick(B + MIN + 15 * S);
    expect(e.snapshot('sys.comm_lost|m1|on')?.state).toBe('active_unacked');
  });

  it('setLine: health that fell while the line was down alarms at the restore (gap rule off)', () => {
    const e = mk([{ ruleId: SYSTEM_RULE_IDS.lineGap, enabled: false }]);
    e.events([down(B)], B);
    e.dataHealth(health(ids, 40), B + 6 * MIN);
    expect(visibleHealth(e)).toEqual([]);
    e.events([up(B + 12 * MIN)], B + 12 * MIN);
    expect(visibleHealth(e)).toEqual(ids);
  });

  it('syncGaps: a meter still low when the gap ends alarms, though it never did before', () => {
    const e = mk();
    e.events([down(B)], B);
    e.dataHealth(health(ids, 40), B + 6 * MIN);
    e.events([up(B + 12 * MIN)], B + 12 * MIN);
    expect(e.snapshot('sys.data_health|m1|on')).toBeUndefined();
    e.tick(B + 12 * MIN + 65 * MIN);
    expect(visibleHealth(e)).toEqual(ids);
  });

  it('applyLine: the outage starts at `from`, not at the last line_down', () => {
    const e = mk();
    e.applyLine('gw1', { kind: 'down', devices: ids, from: B - 10 * MIN }, B, B);
    e.dataHealth(health(ids, 40), B + MIN);
    e.events([up(B + 2 * MIN)], B + 2 * MIN);
    expect(gap(e)?.ruleName).toBe('Data gap after line outage: 3 meters, 12 min');
  });

  it('after the line came back the next outage is timed from its own start', () => {
    const e = outage();
    e.events([down(B + 40 * MIN, 3)], B + 40 * MIN);
    e.events([up(B + 45 * MIN, 4)], B + 45 * MIN);
    e.dataHealth(health(ids, 40), B + 46 * MIN);
    expect(gap(e)?.ruleName).toBe('Data gap after line outage: 3 meters, 5 min');
  });

  it('isSuppressed: a meter enabled in the middle of a gap stays folded', () => {
    const e = mk();
    e.setDisabledDevices(['m3'], B);
    e.events([down(B)], B);
    e.events([up(B + 12 * MIN)], B + 12 * MIN);
    e.setDisabledDevices([], B + 13 * MIN);
    e.dataHealth(health(['m3'], 40), B + 14 * MIN);
    expect(visibleHealth(e)).toEqual([]);
  });
});

describe('F-12b: partial read (owner answer G2)', () => {
  const partial = (kind: string, t: number, id: number) => ({
    id,
    time: t,
    kind,
    deviceId: 'm1',
    detail: { blocks: ['harmonics', 'energy'] },
  });

  it('one warning per meter that names the register groups; it ends when they read again', () => {
    const e = mk();
    expect(transitions(e.events([partial('partial_read', B, 1)], B))).toEqual(['pickup']);
    expect(e.snapshot('sys.partial_read|m1|on')).toMatchObject({
      deviceId: 'm1',
      priority: 'medium',
      ruleName: 'Partial read: check the register map or meter template (harmonics, energy)',
    });
    // the same warning again (collector restart) is not a second alarm
    expect(transitions(e.events([partial('partial_read', B + S, 2)], B + S))).toEqual([]);
    expect(transitions(e.events([partial('partial_read_restored', B + MIN, 3)], B + MIN))).toEqual([
      'dropout',
    ]);
  });

  it('names the register groups that fail now', () => {
    const e = mk();
    e.events([partial('partial_read', B, 1)], B);
    const o = e.events(
      [{ ...partial('partial_read', B + MIN, 2), detail: { blocks: ['thd'] } }],
      B,
    );
    expect(o.frames.some((f) => f.type === 'alarm' && f.transition === 'update')).toBe(true);
    expect(e.snapshot('sys.partial_read|m1|on')?.ruleName).toBe(
      'Partial read: check the register map or meter template (thd)',
    );
  });

  it('can be switched off, and ends for a meter that no longer exists', () => {
    const off = mk([{ ruleId: SYSTEM_RULE_IDS.partialRead, enabled: false }]);
    expect(transitions(off.events([partial('partial_read', B, 1)], B))).toEqual([]);
    const e = mk();
    e.events([partial('partial_read', B, 1)], B);
    expect(transitions(e.reconcileLines(new Set(['m2']), B + S))).toEqual(['dropout']);
  });
});
