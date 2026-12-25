/**
 * N-12 two alarm levels: every limit just below, at and just above both levels; warning to alarm and back; the
 * three sources of a limit; a limit changed under an open alarm; a missing reading; two sites; user rules.
 */
import {
  LIMIT_DEFAULTS,
  LIMIT_NAMES,
  defaultAlarmRules,
  type AlarmKind,
  type SiteLimits,
} from '@qtech-ems/contracts';
import { NO_REFS, withSiteLimits, type DeviceRefs } from './device-refs';
import { AlarmEngineCore, LEVEL_RAISED_NOTE, RULE_REMOVED_NOTE } from './engine/engine';
import type { EngineOutput, EngineRule } from './engine/state';
import {
  PQ_ALARM_SETTINGS,
  buildPqRules,
  demandLevels,
  muteDuplicates,
  withLimitLevels,
  type PqAlarmSettings,
  type PqMeasure,
} from './limit-levels';
import { legacyToEngineRules } from './rule-mapper';

const UNSET = Object.fromEntries(LIMIT_NAMES.map((n) => [n, null])) as SiteLimits;
const site = (over: Partial<SiteLimits> = {}): SiteLimits => ({ ...UNSET, ...over });
const T0 = Date.UTC(2026, 11, 24, 8, 0, 0);

/** The engine rules a seeded W5 rule becomes with these limits, for one meter. */
function build(
  kind: AlarmKind,
  limits: SiteLimits = UNSET,
  meter: Partial<DeviceRefs> = {},
  params: Record<string, number | null> = {},
  opts: { siteId?: string; device?: string; delays?: boolean } = {},
): EngineRule {
  const device = opts.device ?? 'm1';
  const seed = defaultAlarmRules().find((r) => r.kind === kind);
  const all = { ...(seed?.params ?? { pct: null }), ...params };
  const refs = withSiteLimits({ ...NO_REFS, ...meter }, limits);
  const [rule] = legacyToEngineRules(
    {
      id: `r-${kind}-${opts.siteId ?? 's1'}`,
      siteId: opts.siteId ?? 's1',
      kind,
      enabled: true,
      priority: seed?.priority ?? 'medium',
      params: all,
      raiseDelayS: opts.delays ? (seed?.raiseDelayS ?? 0) : 0,
      clearDelayS: opts.delays ? (seed?.clearDelayS ?? 0) : 0,
    },
    [device],
    () => refs,
    limits.mdiAlarmPct ?? undefined,
  );
  return withLimitLevels(rule!, all, refs, limits);
}

class Run {
  readonly core = new AlarmEngineCore();
  readonly events: string[] = [];
  now = T0;
  constructor(rules: EngineRule[], info: Record<string, { contractMdiKw: number }> = {}) {
    this.core.setDeviceInfo(info);
    this.core.setRules(rules, T0);
  }
  private log(out: EngineOutput): void {
    for (const c of out.commands) {
      if (c.kind !== 'upsert' || !c.transition) continue;
      const t = c.transition;
      if (t.kind !== 'pickup' && t.kind !== 'dropout') continue;
      this.events.push(`${t.kind} ${c.instance.level}${t.note ? ` (${t.note})` : ''}`);
    }
  }
  set(tag: string, v: number | null, q = 0, device = 'm1'): this {
    this.log(this.core.ingest([{ deviceId: device, tagKey: tag, v, q }], this.now));
    return this;
  }
  wait(s: number): this {
    this.now += s * 1000;
    this.log(this.core.tick(this.now));
    return this;
  }
  rules(rules: EngineRule[]): this {
    this.log(this.core.setRules(rules, this.now));
    return this;
  }
  /** Levels of the alarms that are on. */
  on(): string[] {
    return this.core
      .snapshots()
      .filter((s) => s.state === 'active_unacked' || s.state === 'active_acked')
      .map((s) => s.level)
      .sort();
  }
}

/** Which level one reading raises on a fresh engine ('' = none). */
const raised = (
  rule: EngineRule,
  tag: string,
  v: number,
  info: Record<string, { contractMdiKw: number }> = {},
): string => new Run([rule], info).set(tag, v).on().join(',');

const EPS = 0.001;

describe('each limit just below, at and just above', () => {
  const v = build('voltage_ln');
  const hz = build('frequency');
  const pf = build('power_factor');
  const mdi = build('demand_mdi');
  const kw = { m1: { contractMdiKw: 1000 } };
  const thr = v.type === 'threshold' ? v.levels : {};

  it.each([
    ['warning, high', thr.hi!.setpoint, 1, '', 'hi'],
    ['alarm, high', thr.hihi!.setpoint, 1, 'hi', 'hihi'],
    ['warning, low', thr.lo!.setpoint, -1, '', 'lo'],
    ['alarm, low', thr.lolo!.setpoint, -1, 'lo', 'lolo'],
  ])('voltage %s', (_n, limit, out, inside, outside) => {
    expect(raised(v, 'v_an', limit - out * EPS)).toBe(inside);
    expect(raised(v, 'v_an', limit)).toBe(inside);
    expect(raised(v, 'v_an', limit + out * EPS)).toBe(outside);
  });

  it('voltage limits are 6 % and 10 % of 230 V', () => {
    expect([thr.lolo!.setpoint, thr.lo!.setpoint, thr.hi!.setpoint, thr.hihi!.setpoint]).toEqual(
      [207, 216.2, 243.8, 253].map((x) => expect.closeTo(x, 6)),
    );
  });

  it.each([
    ['warning, high', 50.5, 1, '', 'hi'],
    ['alarm, high', 51, 1, 'hi', 'hihi'],
    ['warning, low', 49.5, -1, '', 'lo'],
    ['alarm, low', 49, -1, 'lo', 'lolo'],
  ])('frequency %s', (_n, limit, out, inside, outside) => {
    expect(raised(hz, 'freq', limit - out * EPS)).toBe(inside);
    expect(raised(hz, 'freq', limit)).toBe(inside);
    expect(raised(hz, 'freq', limit + out * EPS)).toBe(outside);
  });

  it.each([
    ['warning', 0.92, '', 'lo'],
    ['alarm', 0.9, 'lo', 'lolo'],
  ])('power factor %s', (_n, limit, inside, outside) => {
    expect(raised(pf, 'pf_total', limit + EPS)).toBe(inside);
    expect(raised(pf, 'pf_total', limit)).toBe(inside);
    expect(raised(pf, 'pf_total', limit - EPS)).toBe(outside);
  });

  it('a leading power factor raises nothing (the limits are for a lagging load)', () => {
    const r = new Run([pf]).set('pf_total_lead', 1).set('pf_total', 0.5);
    expect(r.on()).toEqual([]);
  });

  // demand is rounded to 0.1 % of the contract before it is compared
  it.each([
    ['warning', 850, '', 'warn'],
    ['alarm', 900, 'warn', 'high'],
  ])('demand %s', (_n, limit, inside, outside) => {
    expect(raised(mdi, 'p_dmd_present', limit - 1, kw)).toBe(inside);
    expect(raised(mdi, 'p_dmd_present', limit, kw)).toBe(inside);
    expect(raised(mdi, 'p_dmd_present', limit + 1, kw)).toBe(outside);
  });

  it('the alarm of a level says whether it is the warning or the alarm', () => {
    const r = new Run([v]).set('v_an', 245);
    expect(r.core.snapshots().map((s) => s.ruleName)).toEqual(['Phase voltage (warning)']);
    r.set('v_an', 260);
    expect(r.core.snapshots().find((s) => s.level === 'hihi')!.ruleName).toBe(
      'Phase voltage (alarm)',
    );
  });

  it('both levels keep the priority of the rule; the demand alarm level is high', () => {
    for (const [rule, priority] of [
      [v, 'high'],
      [hz, 'medium'],
    ] as const) {
      const levels = rule.type === 'threshold' ? Object.values(rule.levels) : [];
      expect(levels.map((l) => l!.priority)).toEqual([priority, priority, priority, priority]);
    }
    const r = new Run([mdi], kw).set('p_dmd_present', 860);
    expect(r.core.snapshots()[0]!.priority).toBe('medium');
    r.set('p_dmd_present', 950);
    expect(r.core.snapshots().find((s) => s.level === 'high')!.priority).toBe('high');
  });
});

describe('warning, alarm and back', () => {
  const v = build('voltage_ln', UNSET, {}, {}, { delays: true });

  it('one value over the alarm limit is one alarm, at the alarm level', () => {
    const r = new Run([v]).set('v_an', 260).wait(5);
    expect(r.on()).toEqual(['hihi']);
    expect(r.events).toEqual(['pickup hihi']);
  });

  it('warning to alarm to warning to normal is one alarm at any time, all in the history', () => {
    const r = new Run([v]).set('v_an', 245).wait(5);
    expect(r.on()).toEqual(['hi']);
    r.set('v_an', 260).wait(1);
    expect(r.on()).toEqual(['hi']); // the alarm delay is still running
    r.wait(4);
    expect(r.on()).toEqual(['hihi']);
    r.set('v_an', 245).wait(1).wait(10);
    expect(r.on()).toEqual([]); // the warning has its own raise delay
    r.wait(5);
    expect(r.on()).toEqual(['hi']);
    r.set('v_an', 230).wait(1).wait(10);
    expect(r.on()).toEqual([]);
    expect(r.events).toEqual([
      'pickup hi',
      'pickup hihi',
      `dropout hi (${LEVEL_RAISED_NOTE})`,
      'dropout hihi',
      'pickup hi',
      'dropout hi',
    ]);
  });

  it('a value moving around the alarm limit does not flood: hysteresis and delays hold the alarm', () => {
    const r = new Run([v]).set('v_an', 260).wait(5);
    for (let i = 0; i < 20; i++) r.set('v_an', i % 2 ? 254 : 251).wait(3); // 253 limit, 2.3 V hysteresis
    for (let i = 0; i < 20; i++) r.set('v_an', i % 2 ? 254 : 249).wait(3); // shorter than the clear delay
    expect(r.on()).toEqual(['hihi']);
    expect(r.events).toEqual(['pickup hihi']);
  });

  it('a value moving around the warning limit does not flood', () => {
    const r = new Run([v]).set('v_an', 245).wait(5);
    for (let i = 0; i < 20; i++) r.set('v_an', i % 2 ? 245 : 242).wait(3);
    expect(r.events).toEqual(['pickup hi']);
  });

  it('a missing or bad reading never raises or clears', () => {
    const r = new Run([v]).set('v_an', null).wait(60);
    r.set('v_an', 400, 2).wait(60);
    expect(r.on()).toEqual([]);
    r.set('v_an', 245).wait(5);
    r.set('v_an', 400, 2).wait(60);
    expect(r.on()).toEqual(['hi']);
    r.set('v_an', 260).wait(5);
    r.set('v_an', null).wait(60);
    r.set('v_an', 230, 2).wait(60);
    expect(r.on()).toEqual(['hihi']);
  });

  it('a meter without the measurement has no alarm', () => {
    const r = new Run([v, build('frequency'), build('power_factor')]).set('p_total', 5).wait(60);
    expect(r.on()).toEqual([]);
  });
});

describe('where a limit comes from', () => {
  const at = (r: EngineRule) =>
    r.type === 'threshold'
      ? {
          lolo: r.levels.lolo?.setpoint,
          lo: r.levels.lo?.setpoint,
          hi: r.levels.hi?.setpoint,
          hihi: r.levels.hihi?.setpoint,
        }
      : r.type === 'pf_min'
        ? { alarm: r.min, warn: r.warnMin }
        : r.type === 'demand_mdi'
          ? { warn: r.warnPct, alarm: r.highPct }
          : {};

  it('the site value replaces the default, level by level', () => {
    const s = site({
      vlnNominalV: 240,
      voltageWarnPct: 5,
      voltageAlarmPct: 8,
      freqWarnHz: 1,
      freqAlarmHz: 2,
      pfWarnMin: 0.96,
      pfAlarmMin: 0.95,
      mdiWarnPct: 70,
      mdiAlarmPct: 80,
    });
    expect(at(build('voltage_ln', s))).toEqual({
      lolo: expect.closeTo(220.8, 6),
      lo: 228,
      hi: 252,
      hihi: expect.closeTo(259.2, 6),
    });
    expect(at(build('frequency', s))).toEqual({ lolo: 48, lo: 49, hi: 51, hihi: 52 });
    expect(at(build('power_factor', s))).toEqual({ alarm: 0.95, warn: 0.96 });
    expect(at(build('demand_mdi', s))).toEqual({ warn: 70, alarm: 80 });
  });

  it("the meter's own value beats the site value", () => {
    const s = site({ voltageAlarmPct: 20, freqWarnHz: 0.1, pfAlarmMin: 0.6 });
    const meter = { nominalV: 100, tolPct: 8, tolHz: 0.4, pfMin: 0.8 };
    expect(at(build('voltage_ln', s, meter))).toEqual({
      lolo: 92,
      lo: 94,
      hi: 106,
      hihi: 108,
    });
    expect(at(build('frequency', s, meter))).toEqual({ lolo: 49, lo: 49.6, hi: 50.4, hihi: 51 });
    expect(at(build('power_factor', s, meter))).toEqual({ alarm: 0.8, warn: 0.92 });
  });

  it('a warning that is not tighter than the alarm is left out', () => {
    expect(at(build('voltage_ln', site({ voltageAlarmPct: 5 }))).hi).toBeUndefined();
    expect(at(build('frequency', UNSET, { tolHz: 2 }))).toEqual({
      lolo: 49,
      lo: undefined,
      hi: undefined,
      hihi: 51,
    });
    expect(at(build('power_factor', site({ pfAlarmMin: 0.95 }))).warn).toBeUndefined();
    const mdi = build('demand_mdi', site({ mdiAlarmPct: 80 }));
    expect(at(mdi)).toEqual({ warn: undefined, alarm: 80 });
    const r = new Run([mdi], { m1: { contractMdiKw: 1000 } }).set('p_dmd_present', 870);
    expect(r.on()).toEqual(['high']);
  });

  it('a rule with its own value stays exactly as it is', () => {
    for (const [kind, params] of [
      ['voltage_ln', { tolPct: 3 }],
      ['frequency', { nominalHz: 60 }],
      ['power_factor', { min: 0.8 }],
      ['demand_mdi', { pct: 70 }],
    ] as const) {
      const r = build(kind, UNSET, {}, params);
      expect(r.twoLevel).toBeUndefined();
      expect(r.levelNames).toBeUndefined();
      if (r.type === 'pf_min')
        expect([r.min, r.warnMin, r.lagOnly]).toEqual([0.8, undefined, false]);
    }
  });

  it('two sites with different limits are judged by their own', () => {
    const a = build('voltage_ln', UNSET, {}, {}, { siteId: 'a', device: 'ma' });
    const b = build(
      'voltage_ln',
      site({ voltageWarnPct: 2, voltageAlarmPct: 4 }),
      {},
      {},
      { siteId: 'b', device: 'mb' },
    );
    const r = new Run([a, b]).set('v_an', 241, 0, 'ma').set('v_an', 241, 0, 'mb');
    expect(r.core.snapshots().map((s) => [s.siteId, s.level])).toEqual([['b', 'hihi']]);
  });
});

describe('a limit changed while an alarm is open', () => {
  it('a wider limit ends the alarm, a tighter one raises the warning to the alarm', () => {
    const r = new Run([build('voltage_ln')]).set('v_an', 245);
    expect(r.on()).toEqual(['hi']);
    r.rules([build('voltage_ln', site({ voltageWarnPct: 3, voltageAlarmPct: 5 }))]);
    expect(r.on()).toEqual(['hihi']);
    r.rules([build('voltage_ln', site({ voltageWarnPct: 10, voltageAlarmPct: 15 }))]).wait(1);
    expect(r.on()).toEqual([]);
  });

  it('a level that goes away is ended, not left open', () => {
    const r = new Run([build('voltage_ln')]).set('v_an', 245);
    // alarm at 6 %: no room for a warning, and 245 V is now over the alarm limit
    r.rules([build('voltage_ln', site({ voltageAlarmPct: 6 }))]);
    expect(r.on()).toEqual(['hihi']);
    expect(r.events).toEqual(['pickup hi', `dropout hi (${RULE_REMOVED_NOTE})`, 'pickup hihi']);
  });

  it('typing a value into the rule ends the levels it no longer has', () => {
    const r = new Run([build('power_factor')]).set('pf_total', 0.8);
    expect(r.on()).toEqual(['lolo']);
    r.rules([build('power_factor', UNSET, {}, { min: 0.85 })]).set('pf_total', 0.8);
    expect(r.on()).toEqual(['on']);
  });
});

describe("one report per event beside the user's own rules", () => {
  const user = (setpoint: number, over: Partial<EngineRule> = {}): EngineRule =>
    ({
      id: 'u1',
      name: 'My high volts',
      enabled: true,
      category: 'power_quality',
      priority: 'medium',
      siteId: 's1',
      deviceIds: ['m1'],
      delayOnS: 0,
      delayOffS: 0,
      type: 'threshold',
      tagKey: 'v_ln_avg',
      phaseTagKeys: ['v_an', 'v_bn', 'v_cn'],
      levels: { hi: { setpoint, priority: 'medium' } },
      ...over,
    }) as EngineRule;
  const builtIn = build('voltage_ln');
  const hihi = builtIn.type === 'threshold' ? builtIn.levels.hihi!.setpoint : 0;
  const ruleIds = (r: Run) =>
    r.core
      .snapshots()
      .filter((s) => s.state === 'active_unacked')
      .map((s) => s.ruleId);

  it('at the very same limit the user rule reports it, without a built-in warning next to it', () => {
    const r = new Run(muteDuplicates([builtIn, user(hihi)])).set('v_an', 245);
    expect(ruleIds(r)).toEqual([builtIn.id]);
    r.set('v_an', 260).wait(1);
    expect(ruleIds(r)).toEqual(['u1']);
  });

  it('a user rule at another limit changes nothing', () => {
    const r = new Run(muteDuplicates([builtIn, user(250)])).set('v_an', 260);
    expect(ruleIds(r).sort()).toEqual([builtIn.id, 'u1'].sort());
  });

  it('a disabled user rule or one on another meter mutes nothing', () => {
    for (const u of [user(hihi, { enabled: false }), user(hihi, { deviceIds: ['m2'] })]) {
      const r = new Run(muteDuplicates([builtIn, u])).set('v_an', 260);
      expect(ruleIds(r)).toEqual([builtIn.id]);
    }
  });

  it('a user demand rule at the alarm share is not reported twice', () => {
    const doc = demandLevels(
      { ...build('demand_mdi'), id: 'seeded', twoLevel: undefined } as never,
      UNSET,
    );
    const mine = { ...doc, id: 'u2', twoLevel: undefined, warnPct: 90, highPct: undefined };
    const r = new Run(muteDuplicates([doc, mine as EngineRule]), {
      m1: { contractMdiKw: 1000 },
    }).set('p_dmd_present', 950);
    expect(ruleIds(r)).toEqual(['u2']);
  });
});

describe('unbalance and voltage THD', () => {
  const on: PqAlarmSettings = { priority: 'low', delayOnS: 0, delayOffS: 0, deadbandPct: 0.5 };
  const settings: Record<PqMeasure, PqAlarmSettings> = {
    v_unbalance: on,
    i_unbalance: on,
    thd_v: on,
  };
  const rules = (s: SiteLimits = UNSET) => buildPqRules('s1', ['m1'], s, settings);
  const thd = () => rules().find((r) => r.id === 'sys.limit_thd_v')!;

  it('raises nothing while N-12 has no priority, delay or hysteresis for them', () => {
    expect(PQ_ALARM_SETTINGS).toEqual({ v_unbalance: null, i_unbalance: null, thd_v: null });
    expect(buildPqRules('s1', ['m1'], UNSET)).toEqual([]);
  });

  it.each([
    ['warning', 5, '', 'hi'],
    ['alarm', 8, 'hi', 'hihi'],
  ])('voltage THD %s', (_n, limit, inside, outside) => {
    expect(raised(thd(), 'thd_v_an', limit - EPS)).toBe(inside);
    expect(raised(thd(), 'thd_v_an', limit)).toBe(inside);
    expect(raised(thd(), 'thd_v_an', limit + EPS)).toBe(outside);
  });

  it.each([
    ['v_unbalance', 'v', 2],
    ['i_unbalance', 'i', 10],
  ])('%s has the alarm level only', (measure, q, limit) => {
    const rule = rules().find((r) => r.id === `sys.limit_${measure}`)!;
    const phases = q === 'v' ? ['v_an', 'v_bn', 'v_cn'] : ['i_a', 'i_b', 'i_c'];
    // average 100, so the largest deviation is the unbalance in percent
    const feed = (pct: number) => {
      const r = new Run([rule]);
      [100 + pct, 100 - pct, 100].forEach((v, i) => r.set(phases[i]!, v));
      return r.on().join(',');
    };
    expect(feed(limit - 0.01)).toBe('');
    expect(feed(limit + 0.01)).toBe('hihi');
  });

  it('uses the site values, and a meter without the reading has no alarm', () => {
    const t = rules(site({ thdVWarnPct: 3, thdVAlarmPct: 4 })).find(
      (r) => r.id === 'sys.limit_thd_v',
    )!;
    expect(raised(t, 'thd_v_an', 4.5)).toBe('hihi');
    expect(new Run(rules()).set('freq', 50).wait(60).on()).toEqual([]);
  });
});

describe('review round: user rules, pending warnings and hysteresis', () => {
  const v = build('voltage_ln');
  const limit = (level: 'hihi' | 'lolo', r: EngineRule = v): number =>
    r.type === 'threshold' ? r.levels[level]!.setpoint : 0;
  const user = (over: object = {}): EngineRule =>
    ({
      id: 'u1',
      name: 'My volts',
      enabled: true,
      category: 'power_quality',
      priority: 'medium',
      siteId: 's1',
      deviceIds: ['m1'],
      delayOnS: 0,
      delayOffS: 0,
      type: 'threshold',
      tagKey: 'v_ln_avg',
      phaseTagKeys: ['v_an', 'v_bn', 'v_cn'],
      levels: { hi: { setpoint: limit('hihi'), priority: 'medium' } },
      deadband: { abs: 2 },
      ...over,
    }) as EngineRule;
  const open = (r: Run) =>
    r.core
      .snapshots()
      .filter((s) => s.state === 'active_unacked' || s.state === 'active_acked')
      .map((s) => `${s.ruleId}:${s.level}`)
      .sort();
  const warning = `${v.id}:hi`;
  const builtIn = `${v.id}:hihi`;

  it('the warning comes back after the user rule that reported the alarm is removed', () => {
    const r = new Run(muteDuplicates([v, user()])).set('v_an', 260);
    r.rules(muteDuplicates([v]));
    r.set('v_an', 230).wait(30);
    r.set('v_an', 248).wait(600);
    expect(open(r)).toEqual([warning]);
  });

  it('the warning stays on until the slow user alarm itself is on', () => {
    const r = new Run(muteDuplicates([v, user({ delayOnS: 300 })])).set('v_an', 270);
    expect(open(r)).toEqual([warning]);
    r.wait(299);
    expect(open(r)).toEqual([warning]);
    r.wait(2);
    expect(open(r)).toEqual(['u1:hi']);
  });

  it('one spike past a slow user rule does not end the warning', () => {
    const r = new Run(muteDuplicates([v, user({ delayOnS: 300 })])).set('v_an', 245);
    r.set('v_an', 254).wait(1).set('v_an', 245).wait(1);
    expect(open(r)).toEqual([warning]);
    expect(r.events).toEqual(['pickup hi']);
  });

  it('an open built-in alarm stays until the alarm of a newly added slow rule is on', () => {
    const r = new Run([v]).set('v_an', 260);
    r.rules(muteDuplicates([v, user({ delayOnS: 300 })]));
    r.set('v_an', 260).wait(100);
    expect(open(r)).toEqual([builtIn]);
    r.set('v_an', 260, 1); // a bad reading is not a normal one
    expect(open(r)).toEqual([builtIn]);
    r.set('v_an', 260).wait(301);
    expect(open(r)).toEqual(['u1:hi']);
  });

  it('a bad reading ends neither of two alarms that were both open', () => {
    const r = new Run(muteDuplicates([v, user()]));
    const row = { deviceId: 'm1', state: 'active_unacked' as const };
    r.core.restore(
      [
        { ...row, ruleId: v.id, level: 'hihi' },
        { ...row, ruleId: 'u1', level: 'hi' },
      ],
      r.now,
    );
    r.set('v_an', 260, 1);
    expect(open(r)).toEqual(['u1:hi', builtIn].sort());
  });

  it('inside the hysteresis band of the user alarm no warning appears next to it', () => {
    const r = new Run(muteDuplicates([v, user()])).set('v_an', 260);
    r.set('v_an', limit('hihi') - 1).wait(60);
    expect(open(r)).toEqual(['u1:hi']);
  });

  it('a user rule on one phase leaves the other phases to the built-in alarm', () => {
    const one = user({ tagKey: 'v_an', phaseTagKeys: undefined });
    const r = new Run(muteDuplicates([v, one])).set('v_an', 230).set('v_bn', 280);
    expect(open(r)).toEqual([builtIn]);
  });

  it('three user rules that together read every phase are not doubled', () => {
    const phases = ['v_an', 'v_bn', 'v_cn'].map((t, i) =>
      user({ id: `u${i}`, tagKey: t, phaseTagKeys: undefined }),
    );
    const r = new Run(muteDuplicates([v, ...phases])).set('v_bn', 280);
    expect(open(r)).toEqual(['u1:hi']);
  });

  const pf = build('power_factor');
  const mine = (over: object): EngineRule =>
    ({
      ...user(),
      type: 'pf_min',
      min: pf.type === 'pf_min' ? pf.min : 0,
      lagOnly: true,
      ...over,
    }) as EngineRule;

  it.each([
    ['a minimum load', { minLoadKw: 100 }],
    ['another lagging setting', { lagOnly: false }],
  ])('a user PF rule with %s does not silence the built-in one', (_n, over) => {
    const r = new Run(muteDuplicates([pf, mine(over)])).set('p_total', 50).set('pf_total', 0.5);
    expect(open(r)).toContain(`${pf.id}:lolo`);
  });

  it('a user PF rule that measures the same is the only one', () => {
    const r = new Run(muteDuplicates([pf, mine({})])).set('pf_total', 0.5);
    expect(open(r)).toEqual(['u1:on']);
  });

  it('an acknowledged alarm still blocks the warning', () => {
    const r = new Run([v]).set('v_an', 260);
    r.core.ack(`${v.id}|m1|hihi`, r.now);
    r.set('v_an', 260).wait(1);
    expect(r.on()).toEqual(['hihi']);
  });

  it('a warning that was pending when the alarm took over waits its full delay again', () => {
    const slow = build('voltage_ln', UNSET, {}, {}, { delays: true });
    const { delayOnS: on, delayOffS: off } = slow;
    expect(on).toBeGreaterThan(1);
    const r = new Run([slow]).set('v_an', 260).wait(on);
    expect(r.on()).toEqual(['hihi']);
    r.set('v_an', 245).wait(off + 1);
    expect(r.on()).toEqual([]);
    r.wait(on);
    expect(r.on()).toEqual(['hi']);
  });

  it('the frequency alarm holds inside its hysteresis', () => {
    const hz = build('frequency');
    const r = new Run([hz]).set('freq', limit('hihi', hz) + EPS);
    r.set('freq', limit('hihi', hz) - 0.02).wait(60);
    expect(r.on()).toEqual(['hihi']);
  });

  it('a low voltage warning looser than its alarm is left out', () => {
    const tight = build('voltage_ln', site({ voltageAlarmPct: 5 }));
    expect(tight.type === 'threshold' && Object.keys(tight.levels).sort()).toEqual([
      'hihi',
      'lolo',
    ]);
  });

  it('a demand warning equal to its alarm is left out, also while evaluating', () => {
    const same = build('demand_mdi', site({ mdiWarnPct: 95, mdiAlarmPct: 95 }));
    expect(same.type === 'demand_mdi' && same.warnPct).toBeUndefined();
    const kw = { m1: { contractMdiKw: 1000, mdiAlarmPct: 90 } };
    expect(raised(same, 'p_dmd_present', 920, kw)).toBe('');
  });

  it('a user demand rule over other incomers silences nothing', () => {
    const base = { ...build('demand_mdi'), id: 'seeded' } as EngineRule;
    const all = { ...base, sumDeviceIds: ['m1', 'm2'] } as EngineRule;
    const part = {
      ...base,
      id: 'u2',
      twoLevel: undefined,
      warnPct: 90,
      highPct: undefined,
    } as EngineRule;
    const [first] = muteDuplicates([all, part]);
    expect(first!.muted).toBeUndefined();
  });

  it('the sweep leaves a held-back alarm alone', () => {
    const r = new Run([v]);
    r.core.restore(
      [
        {
          ruleId: v.id,
          deviceId: 'm1',
          level: 'on',
          state: 'active_unacked',
          suppressed: true,
        },
      ],
      r.now,
    );
    r.set('v_an', 230);
    expect(r.events).toEqual([]);
  });
});

describe('review round: a built-in rule that falls back to the average', () => {
  const v = build('voltage_ln');
  const at = v.type === 'threshold' ? v.levels.hihi!.setpoint : 0;
  const user = (id: string, over: object = {}): EngineRule =>
    ({
      id,
      name: 'My volts',
      enabled: true,
      category: 'power_quality',
      priority: 'medium',
      siteId: 's1',
      deviceIds: ['m1'],
      delayOnS: 0,
      delayOffS: 0,
      type: 'threshold',
      tagKey: 'v_an',
      phaseTagKeys: ['v_an', 'v_bn', 'v_cn'],
      levels: { hi: { setpoint: at, priority: 'medium' } },
      ...over,
    }) as EngineRule;
  const phases = ['v_an', 'v_bn', 'v_cn'].map((t, i) =>
    user(`u${i}`, { tagKey: t, phaseTagKeys: undefined }),
  );
  const onAverage = user('avg', { tagKey: 'v_ln_avg', phaseTagKeys: undefined });
  const open = (r: Run) =>
    r.core
      .snapshots()
      .filter((s) => s.state === 'active_unacked')
      .map((s) => `${s.ruleId}:${s.level}`)
      .sort();
  const all = (r: Run, value: number, q = 0) => {
    for (const t of ['v_an', 'v_bn', 'v_cn']) r.set(t, value, q);
    return r;
  };

  it.each([
    ['one rule on all three phases', [user('u1')]],
    ['three single-phase rules', phases],
  ])('a meter that sends only the average still alarms beside %s', (_n, users) => {
    const r = new Run(muteDuplicates([v, ...users])).set('v_ln_avg', 270).wait(60);
    expect(open(r)).toEqual([`${v.id}:hihi`]);
  });

  it.each([
    ['one rule on all three phases', [user('u1')]],
    ['three single-phase rules', phases],
  ])('bad phases with a good average still alarm beside %s', (_n, users) => {
    const r = all(new Run(muteDuplicates([v, ...users])), 270, 1);
    r.set('v_ln_avg', 270).wait(60);
    expect(open(r)).toEqual([`${v.id}:hihi`]);
  });

  it('when the phases come back the user rule takes over, one alarm again', () => {
    const r = new Run(muteDuplicates([v, user('u1')])).set('v_ln_avg', 270).wait(60);
    all(r, 270).wait(1);
    expect(open(r)).toEqual(['u1:hi']);
  });

  it('a user rule on the average itself replaces the fallback, not the phases', () => {
    const only = new Run(muteDuplicates([v, onAverage])).set('v_ln_avg', 270).wait(1);
    expect(open(only)).toEqual(['avg:hi']);
    const withPhases = all(new Run(muteDuplicates([v, onAverage])).set('v_ln_avg', 270), 270);
    expect(open(withPhases)).toEqual(['avg:hi', `${v.id}:hihi`].sort());
  });

  it('voltage THD falls back the same way', () => {
    const settings = { priority: 'low', delayOnS: 0, delayOffS: 0, deadbandPct: 0.5 } as const;
    const [thd] = buildPqRules('s1', ['m1'], UNSET, {
      v_unbalance: null,
      i_unbalance: null,
      thd_v: settings,
    });
    const mine = user('t', {
      tagKey: 'thd_v_an',
      phaseTagKeys: ['thd_v_an', 'thd_v_bn', 'thd_v_cn'],
      levels: { hi: { setpoint: LIMIT_DEFAULTS.thdVAlarmPct, priority: 'low' } },
    });
    const r = new Run(muteDuplicates([thd!, mine])).set('thd_v_ll', 20).wait(1);
    expect(open(r)).toEqual([`${thd!.id}:hihi`]);
  });

  it('a straight jump past a user rule with the same delay writes no short warning', () => {
    const slow = build('voltage_ln', UNSET, {}, {}, { delays: true });
    const { delayOnS, delayOffS } = slow;
    const r = new Run(muteDuplicates([slow, user('u1', { delayOnS, delayOffS })]));
    all(r, 230).set('v_ln_avg', 230);
    all(r, 260).set('v_ln_avg', 260).wait(delayOnS);
    all(r, 260).wait(1);
    expect(r.events).toEqual(['pickup hi']);
    expect(open(r)).toEqual(['u1:hi']);
  });
});

describe('review round: user rules are decided before the built-in ones', () => {
  const slow = build('voltage_ln', UNSET, {}, {}, { delays: true });
  const hi = slow.type === 'threshold' ? slow.levels.hihi!.setpoint : 0;
  const { delayOnS, delayOffS } = slow;
  const mine = (over: object = {}): EngineRule =>
    ({
      id: 'u1',
      name: 'My volts',
      enabled: true,
      category: 'power_quality',
      priority: 'medium',
      siteId: 's1',
      deviceIds: ['m1'],
      delayOnS,
      delayOffS,
      type: 'threshold',
      tagKey: 'v_ln_avg',
      phaseTagKeys: ['v_an', 'v_bn', 'v_cn'],
      levels: { hi: { setpoint: hi, priority: 'medium' } },
      ...over,
    }) as EngineRule;
  const volts = (r: Run, v: number) =>
    r.set('v_an', v).set('v_bn', v).set('v_cn', v).set('v_ln_avg', v);

  it('when the delay ends on a new reading', () => {
    const r = new Run(muteDuplicates([slow, mine()]));
    volts(r, 260);
    r.now += delayOnS * 1000;
    volts(r, 260);
    expect(r.events).toEqual(['pickup hi']);
  });

  it('when both wait from a rule change, and the delay ends on a tick', () => {
    const r = new Run([]);
    volts(r, 230).rules(muteDuplicates([slow, mine()]));
    r.now += 1000;
    volts(r, 230);
    r.rules([]).rules(muteDuplicates([slow, mine()]));
    volts(r, 260).wait(delayOnS);
    expect(r.events).toEqual(['pickup hi']);
  });

  it('when the value was in the warning zone just before it jumped', () => {
    const r = new Run(muteDuplicates([slow, mine()]));
    volts(r, 245);
    r.now += 500;
    volts(r, 260).wait(delayOnS);
    expect(r.events).toEqual(['pickup hi']);
  });

  it('a user rule on the average made while the built-in alarm is open takes over', () => {
    const avg = mine({ id: 'avg', phaseTagKeys: undefined });
    const r = new Run(muteDuplicates([slow])).set('v_ln_avg', 270).wait(delayOnS);
    r.rules(muteDuplicates([slow, avg]))
      .set('v_ln_avg', 270)
      .wait(delayOnS)
      .wait(delayOffS)
      .wait(1);
    expect(r.core.snapshots().filter((s) => s.state === 'active_unacked')).toMatchObject([
      { ruleId: 'avg' },
    ]);
  });
});

describe('review round: another demand reading', () => {
  it('a user rule on the demand peak does not silence the built-in demand rule', () => {
    const base = { ...build('demand_mdi'), id: 'seeded' } as EngineRule;
    const peak = {
      ...base,
      id: 'u2',
      twoLevel: undefined,
      tagKey: 'p_dmd_peak',
      warnPct: 90,
      highPct: undefined,
    } as EngineRule;
    const [first] = muteDuplicates([base, peak]);
    expect(first!.muted).toBeUndefined();
  });
});
