/**
 * N-12 two alarm levels on the built-in limits (owner 2026-12-24). Pure: it turns the engine rules of the
 * stored rules into warning + alarm rules with the values of "Limits and targets".
 *
 *  - A rule whose values are all left empty follows the limits and gets both levels. A rule with a value typed
 *    into it is the user's own and is returned unchanged.
 *  - A warning level exists only while it is tighter than the alarm level.
 *  - Priority and delays are the rule's own. Both levels share them, except the demand alarm level, which has
 *    the engine's `high` default priority.
 *  - A user rule with the very same limit on a meter reports it; the built-in level stays quiet for that meter.
 */
import {
  ALARM_HYSTERESIS,
  LIMIT_DEFAULTS,
  resolveLimit,
  type LimitName,
  type SiteLimits,
} from '@qtech-ems/contracts';
import type { DeviceRefs } from './device-refs';
import { LEVEL_DIRECTION } from './engine/evaluate-threshold';
import { tagFamily } from './engine/derived';
import type {
  DemandMdiRule,
  EnginePriority,
  EngineRule,
  ThresholdLevelKey,
  ThresholdLevels,
} from './engine/state';

const WARNING = ' (warning)';
const ALARM = ' (alarm)';

/** A rule follows the limits when every value in it is empty. */
export const followsLimits = (params: Record<string, number | null | undefined>): boolean =>
  Object.values(params).every((v) => v === null || v === undefined);

const names = (rule: EngineRule, warning: string, alarm: string[]): Record<string, string> => ({
  [warning]: `${rule.name}${WARNING}`,
  ...Object.fromEntries(alarm.map((l) => [l, `${rule.name}${ALARM}`])),
});

/**
 * Both levels of a W5 rule that follows the limits. `rule` is what `legacyToEngineRules` made of it (its single
 * level is the alarm level, except for frequency, where the 0.5 Hz of the template or the site is the warning).
 */
export function withLimitLevels(
  rule: EngineRule,
  params: Record<string, number | null | undefined>,
  refs: DeviceRefs,
  site: SiteLimits,
): EngineRule {
  // a W5 rule may have been edited to a single level: what it leaves behind is ended
  const own: EngineRule = { ...rule, sweepLevels: true };
  if (!followsLimits(params)) return own;
  const of = (n: LimitName): number => resolveLimit(n, site).value;
  const two = { twoLevel: true, sweepLevels: true } as const;

  if (rule.type === 'threshold' && rule.tagKey === 'v_ln_avg' && rule.nominal !== undefined) {
    const nominal = rule.nominal;
    const warnPct = of('voltageWarnPct');
    const lo = nominal * (1 - warnPct / 100);
    const hi = nominal * (1 + warnPct / 100);
    const p = rule.priority;
    const levels: ThresholdLevels = {
      lolo: rule.levels.lo!,
      hihi: rule.levels.hi!,
      ...(lo > rule.levels.lo!.setpoint ? { lo: { setpoint: lo, priority: p } } : {}),
      ...(hi < rule.levels.hi!.setpoint ? { hi: { setpoint: hi, priority: p } } : {}),
    };
    return {
      ...rule,
      ...two,
      levels,
      levelNames: { ...names(rule, 'lo', ['lolo', 'hihi']), hi: `${rule.name}${WARNING}` },
    };
  }
  if (rule.type === 'threshold' && rule.tagKey === 'freq') {
    const nominal = refs.nominalHz ?? LIMIT_DEFAULTS.freqNominalHz;
    const warnHz = refs.tolHz ?? LIMIT_DEFAULTS.freqWarnHz;
    const alarmHz = of('freqAlarmHz');
    const p = rule.priority;
    const levels: ThresholdLevels = {
      lolo: { setpoint: nominal - alarmHz, priority: p },
      hihi: { setpoint: nominal + alarmHz, priority: p },
      ...(warnHz < alarmHz ? { lo: rule.levels.lo!, hi: rule.levels.hi! } : {}),
    };
    return {
      ...rule,
      ...two,
      levels,
      deadband: { abs: ALARM_HYSTERESIS.hz },
      levelNames: { ...names(rule, 'lo', ['lolo', 'hihi']), hi: `${rule.name}${WARNING}` },
    };
  }
  if (rule.type === 'pf_min') {
    const warnMin = of('pfWarnMin');
    return {
      ...rule,
      ...two,
      // N-12: the power factor limits are for a lagging load
      lagOnly: true,
      ...(warnMin > rule.min ? { warnMin } : {}),
      levelNames: names(rule, 'lo', ['lolo']),
    };
  }
  if (rule.type === 'demand_mdi') return demandLevels(rule, site);
  return own;
}

/** A demand rule without its own percentages: warning and alarm at the site's two. */
export function demandLevels(rule: DemandMdiRule, site: SiteLimits): EngineRule {
  const warnPct = resolveLimit('mdiWarnPct', site).value;
  const highPct = resolveLimit('mdiAlarmPct', site).value;
  const two = {
    ...rule,
    twoLevel: true,
    sweepLevels: true,
    levelNames: names(rule, 'warn', ['high']),
  };
  // no warning inside the alarm limit: the alarm level alone (`evaluateMdi` leaves `warn` out)
  if (!(warnPct < highPct)) {
    const alone: EngineRule = { ...two, highPct };
    delete alone.warnPct;
    return alone;
  }
  return { ...two, warnPct, highPct };
}

// ------------------------------------------------------------------------------------------ one report per event

/** What one level of a rule reports: measure, side and limit. */
function reports(r: EngineRule): { level: string; key: string }[] {
  const key = (family: string, dir: string, v: number): string =>
    `${family}|${dir}|${Math.round(v * 1e6) / 1e6}`;
  if (r.type === 'threshold' || r.type === 'derived_threshold') {
    const family = r.type === 'threshold' ? tagFamily(r.tagKey) : r.metric;
    return (Object.entries(r.levels) as [ThresholdLevelKey, { setpoint: number }][]).map(
      ([level, c]) => ({ level, key: key(family, LEVEL_DIRECTION[level], c.setpoint) }),
    );
  }
  if (r.type === 'pf_min') {
    if (!r.twoLevel) return [{ level: 'on', key: key('pf', 'low', r.min) }];
    return [
      { level: 'lolo', key: key('pf', 'low', r.min) },
      ...(r.warnMin === undefined ? [] : [{ level: 'lo', key: key('pf', 'low', r.warnMin) }]),
    ];
  }
  if (r.type === 'demand_mdi') {
    // a summed demand is the same measurement only over the same incomers
    const family = `demand:${[...(r.sumDeviceIds ?? r.deviceIds)].sort().join(',')}`;
    return [
      ...(r.warnPct === undefined ? [] : [{ level: 'warn', key: key(family, 'high', r.warnPct) }]),
      ...(r.highPct === undefined ? [] : [{ level: 'high', key: key(family, 'high', r.highPct) }]),
    ];
  }
  return [];
}

/** Marks, per meter, the built-in levels that an enabled user rule already reports at the very same limit. */
export function muteDuplicates(rules: readonly EngineRule[]): EngineRule[] {
  const taken = new Set<string>();
  for (const r of rules) {
    if (r.twoLevel || r.builtIn || !r.enabled) continue;
    for (const dev of r.deviceIds) for (const x of reports(r)) taken.add(`${dev}|${x.key}`);
  }
  return rules.map((r) => {
    if (!r.twoLevel) return r;
    const muted = new Map<string, Set<string>>();
    const own = reports(r);
    for (const dev of r.deviceIds) {
      const levels = own.filter((x) => taken.has(`${dev}|${x.key}`)).map((x) => x.level);
      if (levels.length > 0) muted.set(dev, new Set(levels));
    }
    return muted.size > 0 ? { ...r, muted } : r;
  });
}

// ------------------------------------------------------------------------------- unbalance and voltage THD

export type PqMeasure = 'v_unbalance' | 'i_unbalance' | 'thd_v';

/** What an alarm needs besides its limit. N-12 gives none of it for these three. */
export interface PqAlarmSettings {
  priority: EnginePriority;
  delayOnS: number;
  delayOffS: number;
  /** How far back inside the limit a value must be to clear (percentage points). */
  deadbandPct: number;
}

/**
 * NOT SET (owner decision pending): N-12 has the limits of these alarms but no priority, delay or hysteresis,
 * so none of them is raised. Filling one in switches it on.
 */
export const PQ_ALARM_SETTINGS: Readonly<Record<PqMeasure, PqAlarmSettings | null>> = {
  v_unbalance: null,
  i_unbalance: null,
  thd_v: null,
};

const PQ: Record<PqMeasure, { name: string; warn?: LimitName; alarm: LimitName }> = {
  v_unbalance: { name: 'Voltage unbalance', alarm: 'vUnbalanceAlarmPct' },
  i_unbalance: { name: 'Current unbalance', alarm: 'iUnbalanceAlarmPct' },
  thd_v: { name: 'Voltage THD', warn: 'thdVWarnPct', alarm: 'thdVAlarmPct' },
};

export const pqRuleId = (measure: PqMeasure): string => `sys.limit_${measure}`;

/** The built-in unbalance and voltage THD rules of a site: one per measure that has its settings. */
export function buildPqRules(
  siteId: string,
  deviceIds: readonly string[],
  site: SiteLimits,
  settings: Readonly<Record<PqMeasure, PqAlarmSettings | null>> = PQ_ALARM_SETTINGS,
): EngineRule[] {
  const out: EngineRule[] = [];
  for (const measure of Object.keys(PQ) as PqMeasure[]) {
    const s = settings[measure];
    if (!s) continue;
    const def = PQ[measure];
    const alarm = resolveLimit(def.alarm, site).value;
    const warn = def.warn ? resolveLimit(def.warn, site).value : undefined;
    const levels: ThresholdLevels = {
      hihi: { setpoint: alarm, priority: s.priority },
      ...(warn !== undefined && warn < alarm
        ? { hi: { setpoint: warn, priority: s.priority } }
        : {}),
    };
    const base = {
      id: pqRuleId(measure),
      name: def.name,
      enabled: true,
      category: 'power_quality' as const,
      priority: s.priority,
      siteId,
      deviceIds,
      delayOnS: s.delayOnS,
      delayOffS: s.delayOffS,
      twoLevel: true,
      sweepLevels: true,
      levelNames: { hi: `${def.name}${WARNING}`, hihi: `${def.name}${ALARM}` },
      levels,
      deadband: { abs: s.deadbandPct },
      unit: '%',
    };
    out.push(
      measure === 'thd_v'
        ? {
            ...base,
            type: 'threshold',
            tagKey: 'thd_v_ll',
            phaseTagKeys: ['thd_v_an', 'thd_v_bn', 'thd_v_cn'],
          }
        : { ...base, type: 'derived_threshold', metric: measure },
    );
  }
  return out;
}
