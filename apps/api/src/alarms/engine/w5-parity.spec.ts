/**
 * W5 parity: the five W5 rule kinds (alarms-lite) reproduce the outcomes of `alarms/alarms.spec.ts`
 * when expressed as engine rules. The adapter below is test-only; B1.10 owns the real mapping.
 */
import {
  ALARM_FALLBACKS,
  ALARM_HYSTERESIS,
  defaultAlarmRules,
  type AlarmRule,
} from '@qtech-ems/contracts';
import { AlarmEngineCore } from './engine';
import type { DeviceInfo, EngineRule, ValueDelta } from './state';
import { S, T0, d, transitions } from './testkit';

interface Refs {
  nominalV?: number;
  tolPct?: number;
  nominalHz?: number;
  tolHz?: number;
  pfMin?: number;
}

function toEngine(w5: AlarmRule, refs: Refs = {}, device = 'm'): EngineRule {
  const base = {
    id: w5.id,
    name: w5.kind,
    enabled: w5.enabled,
    category: 'power_quality' as const,
    priority: w5.priority,
    siteId: w5.siteId,
    deviceIds: [device],
    delayOnS: w5.raiseDelayS,
    delayOffS: w5.clearDelayS,
  };
  switch (w5.kind) {
    case 'voltage_ln': {
      const nominal = w5.params['nominalV'] ?? refs.nominalV ?? ALARM_FALLBACKS.nominalV;
      const tol = w5.params['tolPct'] ?? refs.tolPct ?? ALARM_FALLBACKS.tolPct;
      return {
        ...base,
        type: 'threshold',
        tagKey: 'v_ln_avg',
        phaseTagKeys: ['v_an', 'v_bn', 'v_cn'],
        levels: {
          lo: { setpoint: nominal * (1 - tol / 100), priority: w5.priority },
          hi: { setpoint: nominal * (1 + tol / 100), priority: w5.priority },
        },
        deadband: { abs: (nominal * ALARM_HYSTERESIS.voltagePct) / 100 },
        nominal,
      };
    }
    case 'frequency': {
      const nominal = w5.params['nominalHz'] ?? refs.nominalHz ?? ALARM_FALLBACKS.nominalHz;
      const tol = w5.params['tolHz'] ?? ALARM_FALLBACKS.tolHz;
      return {
        ...base,
        type: 'threshold',
        tagKey: 'freq',
        levels: {
          lo: { setpoint: nominal - tol, priority: w5.priority },
          hi: { setpoint: nominal + tol, priority: w5.priority },
        },
        deadband: { abs: ALARM_HYSTERESIS.hz },
      };
    }
    case 'power_factor':
      return {
        ...base,
        type: 'pf_min',
        min: w5.params['min'] ?? refs.pfMin ?? ALARM_FALLBACKS.pfMin,
        lagOnly: false,
        deadband: { abs: ALARM_HYSTERESIS.pf },
      };
    case 'demand_mdi':
      return {
        ...base,
        type: 'demand_mdi',
        warnPct: w5.params['pct'] ?? ALARM_FALLBACKS.mdiPct,
      };
    case 'comm_loss':
      return { ...base, type: 'comm_loss' };
  }
}

const w5Rule = (kind: AlarmRule['kind'], over: Partial<AlarmRule> = {}): AlarmRule => {
  const dflt = defaultAlarmRules().find((r) => r.kind === kind)!;
  return {
    ...dflt,
    id: `r-${kind}`,
    siteId: 's1',
    updatedAt: '',
    raiseDelayS: 0,
    clearDelayS: 0,
    ...over,
  };
};

const vals = (o: Record<string, number>): ValueDelta[] =>
  Object.entries(o).map(([k, v]) => d('m', k, v));

function run(
  w5: AlarmRule,
  steps: { values?: Record<string, number>; online?: boolean; bad?: [string, number, number] }[],
  opts: { refs?: Refs; info?: DeviceInfo } = {},
) {
  const e = new AlarmEngineCore();
  e.setRules([toEngine(w5, opts.refs)], T0);
  if (opts.info) e.setDeviceInfo({ m: opts.info });
  let t = T0;
  for (const s of steps) {
    if (s.online !== undefined) e.deviceStatus('m', s.online, t);
    if (s.values) e.ingest(vals(s.values), t);
    if (s.bad) e.ingest([d('m', s.bad[0], s.bad[1], s.bad[2])], t);
    t += S;
  }
  return e;
}

const state = (e: AlarmEngineCore, rule: string, level: string) => e.snapshot(`${rule}|m|${level}`);
const volts = (a: number, b = 230, c = 230) => ({ v_an: a, v_bn: b, v_cn: c });

describe('W5 observeDevice parity', () => {
  const v = w5Rule('voltage_ln');
  it('uses 230 V +-10 % when nothing else is known', () => {
    const low = run(v, [{ values: volts(206.9) }]);
    expect(state(low, v.id, 'lo')).toMatchObject({
      state: 'active_unacked',
      setpoint: 207,
      extremeValue: 206.9,
      extremePhase: 'L1',
      direction: 'low',
    });
    // 207.1 is inside the limit but within the margin: holds an active alarm, does not raise a new one
    expect(state(run(v, [{ values: volts(207.1) }]), v.id, 'lo')).toBeUndefined();
    const held = run(v, [{ values: volts(206.9) }, { values: volts(207.1) }]);
    expect(state(held, v.id, 'lo')?.state).toBe('active_unacked');
    const cleared = run(v, [{ values: volts(206.9) }, { values: volts(230) }]);
    expect(state(cleared, v.id, 'lo')?.state).toBe('rtn_unacked');
    const high = run(v, [{ values: volts(230, 254) }]);
    expect(state(high, v.id, 'hi')).toMatchObject({
      state: 'active_unacked',
      extremeValue: 254,
      extremePhase: 'L2',
    });
  });
  it('takes the nominal from the template and lets the rule override it', () => {
    const refs = { nominalV: 120, tolPct: 5 };
    expect(state(run(v, [{ values: volts(113) }], { refs }), v.id, 'lo')?.state).toBe(
      'active_unacked',
    );
    const own = w5Rule('voltage_ln', { params: { nominalV: 400, tolPct: 10 } });
    expect(state(run(own, [{ values: volts(230) }], { refs }), own.id, 'lo')?.state).toBe(
      'active_unacked',
    );
  });
  it('is unknown for offline meters and missing or bad readings', () => {
    expect(state(run(v, [{ online: false, values: { v_an: 100 } }]), v.id, 'lo')).toBeUndefined();
    expect(state(run(v, []), v.id, 'lo')).toBeUndefined();
    expect(state(run(v, [{ bad: ['v_an', 100, 2] }]), v.id, 'lo')).toBeUndefined();
    expect(state(run(v, [{ values: { v_ln_avg: 200 } }]), v.id, 'lo')?.state).toBe(
      'active_unacked',
    );
  });
  it('frequency', () => {
    const f = w5Rule('frequency');
    expect(state(run(f, [{ values: { freq: 49.4 } }]), f.id, 'lo')).toMatchObject({
      state: 'active_unacked',
      direction: 'low',
    });
    expect(state(run(f, [{ values: { freq: 50.46 } }]), f.id, 'hi')).toBeUndefined();
    const held = run(f, [{ values: { freq: 50.6 } }, { values: { freq: 50.46 } }]);
    expect(state(held, f.id, 'hi')?.state).toBe('active_unacked');
  });
  it('power factor uses the magnitude', () => {
    const pf = w5Rule('power_factor');
    expect(state(run(pf, [{ values: { pf_total: -0.85 } }]), pf.id, 'on')).toMatchObject({
      state: 'active_unacked',
      lastValue: 0.85,
    });
    expect(state(run(pf, [{ values: { pf_total: 0.97 } }]), pf.id, 'on')).toBeUndefined();
  });
  it('communication loss follows the live online flag', () => {
    const c = w5Rule('comm_loss');
    expect(state(run(c, [{ online: false }]), c.id, 'on')?.state).toBe('active_unacked');
    expect(state(run(c, [{ online: true }]), c.id, 'on')).toBeUndefined();
    expect(state(run(c, []), c.id, 'on')).toBeUndefined();
  });
  it('demand as a share of the contract MDI', () => {
    const m = w5Rule('demand_mdi');
    const info = { contractMdiKw: 750 };
    expect(
      state(run(m, [{ values: { p_dmd_present: 700 } }], { info }), m.id, 'warn'),
    ).toMatchObject({
      state: 'active_unacked',
      lastValue: 93.3,
    });
    expect(
      state(run(m, [{ values: { p_dmd_present: 500 } }], { info }), m.id, 'warn'),
    ).toBeUndefined();
    expect(
      state(
        run(m, [{ values: { p_dmd_present: 500 } }], { info: { contractMdiKw: null } }),
        m.id,
        'warn',
      ),
    ).toBeUndefined();
  });
});

describe('W5 AlarmEngine (debounce) parity', () => {
  const v = w5Rule('voltage_ln', { raiseDelayS: 5, clearDelayS: 10 });
  const key = `${v.id}|m|lo`;
  const mk = () => {
    const e = new AlarmEngineCore();
    e.setRules([toEngine(v)], T0);
    return e;
  };
  const low = (e: AlarmEngineCore, ms: number, a = 200) => e.ingest(vals(volts(a)), T0 + ms);
  const ok = (e: AlarmEngineCore, ms: number) => e.ingest(vals(volts(230)), T0 + ms);

  it('raises only after the raise delay and forgets a short dip', () => {
    const e = mk();
    expect(transitions(low(e, 0))).toEqual([]);
    expect(transitions(low(e, 4000))).toEqual([]);
    expect(transitions(ok(e, 4500))).toEqual([]);
    expect(transitions(low(e, 5000))).toEqual([]);
    expect(transitions(low(e, 10_000, 199))).toEqual(['pickup']);
  });
  it('tracks the peak and clears only after the clear delay inside the margin', () => {
    const e = mk();
    low(e, 0, 200);
    low(e, 5000, 190);
    expect(e.snapshot(key)).toMatchObject({ state: 'active_unacked', extremeValue: 190 });
    e.ingest(vals(volts(207.5)), T0 + 6000); // hold
    e.ingest(vals(volts(207.5)), T0 + 30_000);
    expect(e.snapshot(key)?.state).toBe('active_unacked');
    ok(e, 31_000);
    ok(e, 40_000);
    expect(e.snapshot(key)?.state).toBe('active_unacked');
    expect(transitions(ok(e, 41_000))).toEqual(['dropout']);
    expect(e.snapshot(key)).toMatchObject({ state: 'rtn_unacked', extremeValue: 190 });
  });
  it('a relapse resets the clear timer; unknown changes nothing', () => {
    const e = mk();
    low(e, 0);
    low(e, 5000);
    ok(e, 8000);
    low(e, 12_000);
    expect(transitions(ok(e, 12_000 + 1000))).toEqual([]);
    expect(transitions(e.ingest([d('m', 'v_an', null, 2)], T0 + 20_000))).toEqual([]);
    expect(transitions(e.tick(T0 + 22_000))).toEqual([]);
    expect(e.snapshot(key)?.state).toBe('active_unacked');
    expect(transitions(e.tick(T0 + 23_000))).toEqual(['dropout']);
  });
  it('closes an active alarm whose rule or meter is gone', () => {
    const e = mk();
    low(e, 0);
    low(e, 5000);
    expect(transitions(e.setRules([], T0 + 6000))).toEqual(['dropout']);
    const f = mk();
    low(f, 0);
    low(f, 5000);
    f.setRules([{ ...toEngine(v), deviceIds: [] }], T0 + 6000);
    expect(f.snapshot(key)?.suppressed).toBe(true); // retired meter: suppressed, not counted
    expect(f.counts().high).toBe(0);
  });
  it('follows a changed priority', () => {
    const e = mk();
    low(e, 0);
    low(e, 5000);
    expect(e.counts().high).toBe(1);
    e.setRules([toEngine({ ...v, priority: 'low' })], T0 + 6000);
    expect(e.snapshot(key)?.priority).toBe('low');
    expect(e.counts()).toMatchObject({ high: 0, low: 1 });
  });
  it('extreme keeps the lowest for low and the highest for high', () => {
    const e = mk();
    low(e, 0, 200);
    low(e, 5000, 190);
    low(e, 6000, 200);
    expect(e.snapshot(key)?.extremeValue).toBe(190);
    const h = w5Rule('frequency', { raiseDelayS: 0 });
    const g = new AlarmEngineCore();
    g.setRules([toEngine(h)], T0);
    g.ingest([d('m', 'freq', 50.7)], T0);
    g.ingest([d('m', 'freq', 50.9)], T0 + S);
    g.ingest([d('m', 'freq', 50.8)], T0 + 2 * S);
    expect(g.snapshot(`${h.id}|m|hi`)?.extremeValue).toBe(50.9);
  });
});
