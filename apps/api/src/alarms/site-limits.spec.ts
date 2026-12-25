/**
 * "Limits and targets" in the alarm limits: the rule's own value, then the meter's, then the site's, then the
 * built-in default. With nothing entered every setpoint is the one the alarms had before the page existed.
 */
import { LIMIT_NAMES, LIMIT_SETTING_KEYS, type SiteLimits } from '@qtech-ems/contracts';
import type { SettingsRepository } from '../app-db/app.repositories';
import { readSiteLimits } from '../settings/site-limits';
import { NO_REFS, withSiteLimits, type DeviceRefs } from './device-refs';
import { evaluateMdi } from './engine/evaluate-mdi';
import type { DemandMdiRule, EvalCtx } from './engine/state';
import { legacyToEngineRules, type LegacyRuleInput } from './rule-mapper';

const UNSET = Object.fromEntries(LIMIT_NAMES.map((n) => [n, null])) as SiteLimits;
const SITE: SiteLimits = {
  ...UNSET,
  vlnNominalV: 240,
  voltageAlarmPct: 5,
  freqNominalHz: 60,
  freqWarnHz: 1,
  pfAlarmMin: 0.95,
  mdiAlarmPct: 80,
};
const METER: DeviceRefs = {
  ...NO_REFS,
  nominalV: 120,
  tolPct: 4,
  nominalHz: 55,
  tolHz: 2,
  pfMin: 0.8,
};

const rule = (kind: LegacyRuleInput['kind'], params: Record<string, number | null> = {}) => ({
  id: 'r',
  siteId: 's1',
  kind,
  enabled: true,
  priority: 'high' as const,
  params,
  raiseDelayS: 0,
  clearDelayS: 0,
});

/** The setpoints of the one engine rule a W5 rule becomes. */
function limits(
  kind: LegacyRuleInput['kind'],
  meter: DeviceRefs,
  site: SiteLimits,
  params: Record<string, number | null> = {},
): (number | undefined)[] {
  const [r] = legacyToEngineRules(
    rule(kind, params),
    ['m1'],
    () => withSiteLimits(meter, site),
    site.mdiAlarmPct ?? undefined,
  );
  if (r!.type === 'threshold') return [r!.levels.lo?.setpoint, r!.levels.hi?.setpoint];
  if (r!.type === 'pf_min') return [r!.min];
  if (r!.type === 'demand_mdi') return [r!.warnPct];
  return [];
}

describe('alarm limits from "Limits and targets"', () => {
  it('with nothing entered every alarm limit is the one from before', () => {
    expect(limits('voltage_ln', NO_REFS, UNSET)).toEqual([207, 253.00000000000003]);
    expect(limits('frequency', NO_REFS, UNSET)).toEqual([49.5, 50.5]);
    expect(limits('power_factor', NO_REFS, UNSET)).toEqual([0.9]);
    expect(limits('demand_mdi', NO_REFS, UNSET)).toEqual([90]);
    expect(withSiteLimits(NO_REFS, UNSET)).toEqual(NO_REFS);
  });

  it('the site value replaces the built-in default', () => {
    expect(limits('voltage_ln', NO_REFS, SITE)).toEqual([228, 252]);
    expect(limits('frequency', NO_REFS, SITE)).toEqual([59, 61]);
    expect(limits('power_factor', NO_REFS, SITE)).toEqual([0.95]);
    expect(limits('demand_mdi', NO_REFS, SITE)).toEqual([80]);
  });

  it("the meter's own value beats the site value", () => {
    expect(limits('voltage_ln', METER, SITE)).toEqual([115.19999999999999, 124.80000000000001]);
    expect(limits('frequency', METER, SITE)).toEqual([53, 57]);
    expect(limits('power_factor', METER, SITE)).toEqual([0.8]);
  });

  it("an alarm rule's own value beats both", () => {
    expect(limits('voltage_ln', METER, SITE, { nominalV: 100, tolPct: 10 })).toEqual([
      90, 110.00000000000001,
    ]);
    expect(limits('frequency', METER, SITE, { nominalHz: 50, tolHz: 0.2 })).toEqual([49.8, 50.2]);
    expect(limits('power_factor', METER, SITE, { min: 0.85 })).toEqual([0.85]);
    expect(limits('demand_mdi', METER, SITE, { pct: 70 })).toEqual([70]);
  });

  it('a demand rule document without a level uses the site warning level', () => {
    const doc = { type: 'demand_mdi', priority: 'medium' } as DemandMdiRule;
    const ctx = (mdiAlarmPct: number | null) =>
      ({ info: { contractMdiKw: 1000, mdiAlarmPct } }) as EvalCtx;
    expect(evaluateMdi(doc, ctx(null))[0]!.setpoint).toBe(90);
    expect(evaluateMdi(doc, ctx(80))[0]!.setpoint).toBe(80);
    expect(evaluateMdi({ ...doc, warnPct: 75 }, ctx(80))[0]!.setpoint).toBe(75);
  });

  it('reads each entered value from its key; a cleared one is null', async () => {
    const stored: Record<string, unknown> = {
      [LIMIT_SETTING_KEYS.pfAlarmMin]: { v: 0.92 },
      [LIMIT_SETTING_KEYS.freqWarnHz]: { v: null },
    };
    const repo = {
      get: (_site: string, key: string) =>
        Promise.resolve(key in stored ? { value: stored[key] } : null),
    } as unknown as SettingsRepository;
    expect(await readSiteLimits(repo, 's1')).toEqual({ ...UNSET, pfAlarmMin: 0.92 });
  });
});
