import { AlarmEngineCore, METER_REPLACED_NOTE } from './engine';
import type { EngineOutput } from './state';
import { buildSystemRules, SYSTEM_RULE_IDS } from './system-rules';
import { d, hiRule, incidents, S, T0, transitions, upserts } from './testkit';

/** F-11 (R5-5, step A1 and A2): the alarms of a replaced meter. */
const KEY = 'hi|m1|hi';
const HELD = `${SYSTEM_RULE_IDS.energyHeld}|m1|on`;

const make = () => {
  const e = new AlarmEngineCore();
  const rules = [
    hiRule({ deviceIds: ['m1', 'm2'] }),
    ...buildSystemRules({ siteId: 's1', allDeviceIds: ['m1', 'm2'] }),
  ];
  e.setRules(rules, T0);
  return { e, rules };
};
const raised = () => {
  const x = make();
  x.e.ingest([d('m1', 'v_an', 150)], T0);
  return x;
};
const notes = (o: EngineOutput) => upserts(o).map((c) => c.transition?.note ?? null);

describe('a meter that was replaced and is switched off', () => {
  it('ends its active alarm, which stays to be acknowledged', () => {
    const { e } = raised();
    const out = e.setReplacedDevices(['m1'], T0 + S);
    expect(transitions(out)).toEqual(['dropout']);
    expect(notes(out)).toEqual([METER_REPLACED_NOTE]);
    expect(e.snapshot(KEY)).toMatchObject({ state: 'rtn_unacked', suppressed: false });
    expect(e.counts()).toMatchObject({ high: 1, unacked: 1 });
    // the meter is switched off: nothing raises it again, and the next rebuild leaves it
    expect(transitions(e.setDisabledDevices(['m1'], T0 + 2 * S))).toEqual([]);
    expect(e.ingest([d('m1', 'v_an', 160)], T0 + 3 * S).commands).toEqual([]);
    expect(e.setReplacedDevices(['m1'], T0 + 4 * S).commands).toEqual([]);
  });

  it('brings back an alarm that was hidden since the meter was switched off, then ends it', () => {
    const { e } = raised();
    e.setDisabledDevices(['m1'], T0 + S);
    const out = e.setReplacedDevices(['m1'], T0 + 2 * S);
    expect(transitions(out)).toEqual(['unsuppress', 'dropout']);
    expect(e.snapshot(KEY)).toMatchObject({ state: 'rtn_unacked', suppressed: false });
  });

  it('an acknowledged alarm ends and is gone', () => {
    const { e } = raised();
    e.ack(KEY, T0 + S, 'u1', null);
    e.setReplacedDevices(['m1'], T0 + 2 * S);
    expect(e.snapshot(KEY)?.state ?? 'normal').toBe('normal');
    expect(e.counts()).toMatchObject({ high: 0, unacked: 0 });
  });

  it('ends a shelf', () => {
    const { e } = raised();
    e.shelve(KEY, 60, T0 + S, 'u1', 'planned');
    const out = e.setReplacedDevices(['m1'], T0 + 2 * S);
    expect(transitions(out)).toEqual(['unshelve', 'dropout']);
    expect(e.snapshot(KEY)).toMatchObject({ state: 'rtn_unacked', shelvedUntil: null });
    expect(e.counts()).toMatchObject({ shelved: 0, unacked: 1 });
  });

  it('its incident closes in the usual way', () => {
    const { e } = raised();
    e.setReplacedDevices(['m1'], T0 + S);
    let closed = false;
    for (let t = 2; t <= 3600 && !closed; t += 10)
      closed = incidents(e.tick(T0 + t * S)).some((c) => c.op === 'close');
    expect(closed).toBe(true);
  });

  it('ends the alarms of every meter of a chain, and no other meter', () => {
    const { e } = raised();
    e.ingest([d('m2', 'v_an', 150)], T0);
    e.setReplacedDevices(['m1'], T0 + S);
    expect(e.snapshot('hi|m2|hi')?.state).toBe('active_unacked');
    e.setReplacedDevices(['m1', 'm2'], T0 + 2 * S);
    expect(e.snapshot('hi|m2|hi')?.state).toBe('rtn_unacked');
  });

  it('undo reopens nothing; the meter is then hidden like any switched-off meter', () => {
    const { e } = raised();
    e.setReplacedDevices(['m1'], T0 + S);
    const out = e.setReplacedDevices([], T0 + 2 * S);
    expect(transitions(out)).toEqual(['suppress']);
    expect(e.snapshot(KEY)?.state).toBe('rtn_unacked');
  });

  it('without a replaced meter nothing at all happens', () => {
    const { e } = raised();
    e.setDisabledDevices(['m1'], T0 + S);
    expect(e.setReplacedDevices([], T0 + 2 * S)).toEqual({ commands: [], frames: [] });
    expect(e.snapshot(KEY)).toMatchObject({ state: 'active_unacked', suppressed: true });
  });

  it('switched on again as a spare it raises its own alarms', () => {
    const { e, rules } = raised();
    e.setReplacedDevices(['m1'], T0 + S);
    e.setReplacedDevices([], T0 + 2 * S);
    e.setRules(rules, T0 + 2 * S);
    e.setDisabledDevices([], T0 + 2 * S);
    expect(transitions(e.ingest([d('m1', 'v_an', 170)], T0 + 3 * S))).toEqual(['pickup']);
  });

  it('restores a stored alarm of a meter its rule no longer lists, and ends it', () => {
    const e = new AlarmEngineCore();
    e.setReplacedDevices(['m1'], T0);
    e.setRules([hiRule({ deviceIds: ['m2'] })], T0);
    e.restore(
      [
        {
          ruleId: 'hi',
          deviceId: 'm1',
          level: 'hi',
          state: 'active_unacked',
          startedAt: T0 - S,
          suppressed: true,
        },
      ],
      T0,
    );
    const out = e.setReplacedDevices(['m1'], T0);
    expect(transitions(out)).toEqual(['unsuppress', 'dropout']);
    expect(e.snapshot(KEY)).toMatchObject({ state: 'rtn_unacked', suppressed: false });
    // in use again as a spare: its rule lists it and it is evaluated like any meter
    e.setReplacedDevices([], T0);
    e.setRules([hiRule({ deviceIds: ['m1', 'm2'] })], T0);
    e.setDisabledDevices([], T0);
    expect(transitions(e.ingest([d('m1', 'v_an', 170)], T0 + S))).toEqual(['pickup']);
  });
});

describe('a replaced meter that comes into use again', () => {
  it('forgets what the old meter was last told', () => {
    const { e, rules } = make();
    e.events(
      [{ id: '1', time: T0, kind: 'partial_read', deviceId: 'm1', detail: { blocks: ['a'] } }],
      T0,
    );
    e.setReplacedDevices(['m1'], T0 + S);
    e.setReplacedDevices([], T0 + 2 * S);
    e.setRules(rules, T0 + 2 * S);
    e.setDisabledDevices([], T0 + 2 * S);
    // the next rebuild evaluates the meter's alarms again
    const again = [e.setRules(rules, T0 + 3 * S), e.tick(T0 + 4 * S)];
    expect(again.flatMap(transitions)).not.toContain('pickup');
  });

  it('a stored alarm taken over to be ended stays hidden for a rule that does not list the meter', () => {
    const e = new AlarmEngineCore();
    const rules = [hiRule({ deviceIds: ['m2'] })];
    e.setReplacedDevices(['m1'], T0);
    e.setRules(rules, T0);
    e.restore(
      [{ ruleId: 'hi', deviceId: 'm1', level: 'hi', state: 'rtn_unacked', suppressed: false }],
      T0,
    );
    e.setReplacedDevices([], T0 + S);
    e.setRules(rules, T0 + S);
    e.setDisabledDevices([], T0 + S);
    expect(e.snapshot(KEY)?.suppressed).toBe(true);
  });
});

describe('a held reading of a replaced meter', () => {
  it('raises an alarm, updates its text and clears after the review', () => {
    const { e } = make();
    e.setDisabledDevices(['m1'], T0);
    e.setReplacedDevices(['m1'], T0);
    expect(transitions(e.heldReadings(new Map([['m1', 1]]), T0 + S))).toEqual(['pickup']);
    const more = e.heldReadings(new Map([['m1', 2]]), T0 + 2 * S);
    expect(upserts(more).map((c) => c.instance.ruleName)).toEqual([
      expect.stringContaining('2 waiting'),
    ]);
    expect(transitions(e.heldReadings(new Map(), T0 + 3 * S))).toEqual(['dropout']);
  });

  it('one that was hidden comes back and is not ended by the replacement', () => {
    const { e } = make();
    e.heldReadings(new Map([['m1', 1]]), T0);
    e.setDisabledDevices(['m1'], T0 + S);
    const out = e.setReplacedDevices(['m1'], T0 + 2 * S);
    expect(transitions(out)).toEqual(['unsuppress']);
    expect(e.snapshot(HELD)).toMatchObject({ state: 'active_unacked', suppressed: false });
  });

  it('a retired meter without a replacement raises none, as before', () => {
    const { e } = make();
    e.setDisabledDevices(['m1'], T0);
    e.setReplacedDevices([], T0);
    expect(e.heldReadings(new Map([['m1', 1]]), T0 + S).commands).toEqual([]);
  });
});
