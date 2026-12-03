import { defaultAlarmRules, type AlarmRule } from '@qtech-ems/contracts';
import { AlarmEngine, extreme, type ActiveAlarm, type Observation } from './engine';
import { NO_REFS, observeDemand, observeDevice, type DeviceLive } from './observe';

const rule = (kind: AlarmRule['kind'], over: Partial<AlarmRule> = {}): AlarmRule => {
  const d = defaultAlarmRules().find((r) => r.kind === kind)!;
  return { ...d, id: `r-${kind}`, siteId: 's1', updatedAt: '', ...over };
};
const live = (values: Record<string, number>, online = true): DeviceLive => ({
  online,
  values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { v, q: 0 }])),
});
const volts = (a: number, b = 230, c = 230) => live({ v_an: a, v_bn: b, v_cn: c });

describe('observeDevice', () => {
  const r = rule('voltage_ln');
  it('uses 230 V +-10 % when nothing else is known', () => {
    const o = observeDevice('s1', 'm', r, volts(206.9), NO_REFS);
    expect(o).toMatchObject({
      status: 'violating',
      direction: 'low',
      threshold: 207,
      value: 206.9,
    });
    expect(o.detail).toMatchObject({ phase: 'L1', nominal: 230 });
    expect(observeDevice('s1', 'm', r, volts(207.1), NO_REFS).status).toBe('hold');
    expect(observeDevice('s1', 'm', r, volts(230), NO_REFS).status).toBe('ok');
    expect(observeDevice('s1', 'm', r, volts(230, 254), NO_REFS)).toMatchObject({
      status: 'violating',
      direction: 'high',
      value: 254,
    });
  });
  it('takes the nominal from the template and lets the rule override it', () => {
    const refs = { ...NO_REFS, nominalV: 120, tolPct: 5 };
    expect(observeDevice('s1', 'm', r, volts(113), refs).status).toBe('violating');
    const own = rule('voltage_ln', { params: { nominalV: 400, tolPct: 10 } });
    expect(observeDevice('s1', 'm', own, volts(230), refs).status).toBe('violating');
  });
  it('is unknown for offline meters and missing or bad readings', () => {
    expect(
      observeDevice('s1', 'm', r, volts(100) && live({ v_an: 100 }, false), NO_REFS).status,
    ).toBe('unknown');
    expect(observeDevice('s1', 'm', r, undefined, NO_REFS).status).toBe('unknown');
    const bad: DeviceLive = { online: true, values: { v_an: { v: 100, q: 2 } } };
    expect(observeDevice('s1', 'm', r, bad, NO_REFS).status).toBe('unknown');
    expect(observeDevice('s1', 'm', r, live({ v_ln_avg: 200 }), NO_REFS).status).toBe('violating');
  });
  it('frequency and power factor', () => {
    expect(
      observeDevice('s1', 'm', rule('frequency'), live({ freq: 49.4 }), NO_REFS),
    ).toMatchObject({
      status: 'violating',
      direction: 'low',
    });
    expect(observeDevice('s1', 'm', rule('frequency'), live({ freq: 50.46 }), NO_REFS).status).toBe(
      'hold',
    );
    const pf = rule('power_factor');
    expect(observeDevice('s1', 'm', pf, live({ pf_total: -0.85 }), NO_REFS)).toMatchObject({
      status: 'violating',
      value: 0.85,
    });
    expect(observeDevice('s1', 'm', pf, live({ pf_total: 0.97 }), NO_REFS).status).toBe('ok');
  });
  it('communication loss follows the live online flag', () => {
    const c = rule('comm_loss');
    expect(observeDevice('s1', 'm', c, live({}, false), NO_REFS).status).toBe('violating');
    expect(observeDevice('s1', 'm', c, live({}, true), NO_REFS).status).toBe('ok');
    expect(observeDevice('s1', 'm', c, undefined, NO_REFS).status).toBe('unknown');
  });
  it('demand as a share of the contract MDI', () => {
    const d = rule('demand_mdi');
    expect(observeDemand('s1', 't', d, 700, 750, 'p_total')).toMatchObject({
      status: 'violating',
      value: 93.3,
    });
    expect(observeDemand('s1', 't', d, 500, 750, 'p_total').status).toBe('ok');
    expect(observeDemand('s1', 't', d, 500, null, 'p_total').status).toBe('unknown');
  });
});

describe('AlarmEngine', () => {
  const obs = (status: Observation['status'], value: number | null, over = {}): Observation => ({
    key: 'voltage_ln|m',
    siteId: 's1',
    kind: 'voltage_ln',
    deviceId: 'm',
    ruleId: 'r',
    priority: 'high',
    raiseDelayS: 5,
    clearDelayS: 10,
    status,
    value,
    threshold: 207,
    unit: 'V',
    tagKey: 'v_an',
    direction: 'low',
    detail: {},
    ...over,
  });
  const act = (id = 'a1', peak: number | null = 200): ActiveAlarm => ({
    id,
    peakValue: peak,
    priority: 'high',
    direction: 'low',
  });
  const none = new Map<string, ActiveAlarm>();

  it('raises only after the raise delay and forgets a short dip', () => {
    const e = new AlarmEngine();
    expect(e.step(0, [obs('violating', 200)], none)).toEqual([]);
    expect(e.step(4000, [obs('violating', 200)], none)).toEqual([]);
    expect(e.step(4500, [obs('ok', 230)], none)).toEqual([]);
    expect(e.step(5000, [obs('violating', 200)], none)).toEqual([]);
    const a = e.step(10_000, [obs('violating', 199)], none);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ type: 'open' });
  });
  it('tracks the peak and clears only after the clear delay inside the margin', () => {
    const e = new AlarmEngine();
    const active = new Map([['voltage_ln|m', act()]]);
    expect(e.step(0, [obs('violating', 190)], active)).toEqual([
      { type: 'touch', id: 'a1', lastValue: 190, peakValue: 190 },
    ]);
    // inside the limit but within the margin: hold, no clearing
    expect(e.step(1000, [obs('hold', 207.5)], active)[0]).toMatchObject({ type: 'touch' });
    expect(e.step(30_000, [obs('hold', 207.5)], active)[0]).toMatchObject({ type: 'touch' });
    expect(e.step(31_000, [obs('ok', 230)], active)[0]).toMatchObject({ type: 'touch' });
    expect(e.step(40_000, [obs('ok', 230)], active)[0]).toMatchObject({ type: 'touch' });
    expect(e.step(41_000, [obs('ok', 230)], active)).toEqual([
      { type: 'clear', id: 'a1', lastValue: 230 },
    ]);
  });
  it('a relapse resets the clear timer; unknown changes nothing', () => {
    const e = new AlarmEngine();
    const active = new Map([['voltage_ln|m', act()]]);
    e.step(0, [obs('ok', 230)], active);
    e.step(8000, [obs('violating', 200)], active);
    expect(e.step(12_000, [obs('ok', 230)], active)[0]).toMatchObject({ type: 'touch' });
    expect(e.step(13_000, [obs('unknown', null)], active)).toEqual([]);
  });
  it('closes an active alarm whose rule or meter is gone', () => {
    const e = new AlarmEngine();
    expect(e.step(0, [], new Map([['voltage_ln|m', act()]]))).toEqual([
      { type: 'clear', id: 'a1', lastValue: null },
    ]);
  });
  it('follows a changed priority', () => {
    const e = new AlarmEngine();
    const a = e.step(
      0,
      [obs('violating', 200, { priority: 'low' })],
      new Map([['voltage_ln|m', act()]]),
    );
    expect(a[0]).toMatchObject({ priority: 'low' });
  });
  it('extreme keeps the lowest for low and highest for high', () => {
    expect(extreme('low', 200, 190)).toBe(190);
    expect(extreme('low', 190, 200)).toBe(190);
    expect(extreme('high', 250, 260)).toBe(260);
    expect(extreme('lost', null, 5)).toBeNull();
    expect(extreme('low', null, 5)).toBe(5);
  });
});
