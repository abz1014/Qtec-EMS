/**
 * Stored rule -> engine rule (B1.10). Pure. A W5 rule (no stored document) is expressed as the matching engine
 * rule with the same outcomes as the W5 evaluator (proved by `engine/w5-parity.spec.ts`); a document rule maps
 * field by field. Scope is resolved by the caller (`ScopeResolver`).
 */
import {
  ALARM_HYSTERESIS,
  ALARM_KIND_INFO,
  LIMIT_DEFAULTS,
  AlarmRuleDocSchema,
  type AlarmCategory,
  type AlarmKind,
  type AlarmPriorityV2,
  type AlarmRuleDoc,
} from '@qtech-ems/contracts';
import type { AlarmRuleRecord } from '../app-db/alarm.repositories';
import { DeviceRefs, refsSignature } from './device-refs';
import { engineRuleId } from './engine-map';
import type { EngineRule, RuleBase } from './engine/state';

/** The fields of a W5 rule the mapping reads (satisfied by the contracts `AlarmRule` and by a stored record). */
export interface LegacyRuleInput {
  id: string;
  siteId: string;
  kind: AlarmKind;
  enabled: boolean;
  priority: AlarmPriorityV2;
  params: Record<string, number | null>;
  raiseDelayS: number;
  clearDelayS: number;
  name?: string;
  category?: AlarmCategory;
}

const defined = <T extends object>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/** Which template references a W5 kind reads (meters with equal ones share an engine rule). */
const refSignature = (kind: AlarmKind, r: DeviceRefs): string => {
  switch (kind) {
    case 'voltage_ln':
      return `${r.nominalV}|${r.tolPct}`;
    case 'frequency':
      return `${r.nominalHz}|${r.tolHz}`;
    case 'power_factor':
      return `${r.pfMin}`;
    default:
      return '';
  }
};

function legacyRule(
  w5: LegacyRuleInput,
  ids: readonly string[],
  refs: DeviceRefs,
  group: number,
  mdiAlarmPct: number,
): EngineRule {
  const base: RuleBase = {
    id: engineRuleId(w5.id, group),
    name: w5.name && w5.name !== '' ? w5.name : ALARM_KIND_INFO[w5.kind].label,
    enabled: w5.enabled,
    category: w5.category ?? 'power_quality',
    priority: w5.priority,
    siteId: w5.siteId,
    deviceIds: ids,
    delayOnS: w5.raiseDelayS,
    delayOffS: w5.clearDelayS,
  };
  switch (w5.kind) {
    case 'voltage_ln': {
      const nominal = w5.params['nominalV'] ?? refs.nominalV ?? LIMIT_DEFAULTS.vlnNominalV;
      const tol = w5.params['tolPct'] ?? refs.tolPct ?? LIMIT_DEFAULTS.voltageAlarmPct;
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
        unit: ALARM_KIND_INFO.voltage_ln.unit,
      };
    }
    case 'frequency': {
      const nominal = w5.params['nominalHz'] ?? refs.nominalHz ?? LIMIT_DEFAULTS.freqNominalHz;
      const tol = w5.params['tolHz'] ?? refs.tolHz ?? LIMIT_DEFAULTS.freqWarnHz;
      return {
        ...base,
        type: 'threshold',
        tagKey: 'freq',
        levels: {
          lo: { setpoint: nominal - tol, priority: w5.priority },
          hi: { setpoint: nominal + tol, priority: w5.priority },
        },
        deadband: { abs: ALARM_HYSTERESIS.hz },
        unit: ALARM_KIND_INFO.frequency.unit,
      };
    }
    case 'power_factor':
      return {
        ...base,
        type: 'pf_min',
        min: w5.params['min'] ?? refs.pfMin ?? LIMIT_DEFAULTS.pfAlarmMin,
        lagOnly: false,
        deadband: { abs: ALARM_HYSTERESIS.pf },
      };
    case 'demand_mdi':
      return {
        ...base,
        type: 'demand_mdi',
        warnPct: w5.params['pct'] ?? mdiAlarmPct,
      };
    case 'comm_loss':
      return { ...base, type: 'comm_loss' };
  }
}

/**
 * The engine rules of a W5 rule over its resolved meters. Meters whose template references differ get their own
 * engine rule (`<id>`, `<id>~1`, ...), so each meter keeps the nominal value of its own template like W5.
 */
export function legacyToEngineRules(
  w5: LegacyRuleInput,
  deviceIds: readonly string[],
  refsOf: (deviceId: string) => DeviceRefs,
  mdiAlarmPct: number = LIMIT_DEFAULTS.mdiAlarmPct,
): EngineRule[] {
  if (w5.kind === 'comm_loss' || w5.kind === 'demand_mdi' || deviceIds.length === 0) {
    return [legacyRule(w5, deviceIds, refsOf(deviceIds[0] ?? ''), 0, mdiAlarmPct)];
  }
  const groups = new Map<string, { ids: string[]; refs: DeviceRefs }>();
  for (const id of deviceIds) {
    const refs = refsOf(id);
    const sig = refSignature(w5.kind, refs);
    const g = groups.get(sig);
    if (g) g.ids.push(id);
    else groups.set(sig, { ids: [id], refs });
  }
  return [...groups.values()].map((g, i) => legacyRule(w5, g.ids, g.refs, i, mdiAlarmPct));
}

/** Engine rule of a rule document over its resolved meters. */
export function docToEngineRule(
  rec: Pick<AlarmRuleRecord, 'id' | 'siteId' | 'enabled' | 'priority' | 'category'>,
  doc: AlarmRuleDoc,
  deviceIds: readonly string[],
): EngineRule {
  const base: RuleBase = {
    id: rec.id,
    name: doc.name,
    enabled: rec.enabled,
    category: rec.category,
    priority: rec.priority,
    siteId: rec.siteId,
    deviceIds,
    delayOnS: doc.delayOnS,
    delayOffS: doc.delayOffS,
  };
  switch (doc.type) {
    case 'threshold':
      return defined({
        ...base,
        type: 'threshold' as const,
        tagKey: doc.tagKey,
        phaseTagKeys: doc.phaseTagKeys,
        levels: doc.levels,
        deadband: doc.deadband,
        nominal: doc.nominal,
        unit: doc.unit,
      });
    case 'rate_of_change':
      return defined({
        ...base,
        type: 'rate_of_change' as const,
        tagKey: doc.tagKey,
        delta: doc.delta,
        windowS: doc.windowS,
        direction: doc.direction,
        unit: doc.unit,
      });
    case 'stale':
      return { ...base, type: 'stale', tagKey: doc.tagKey, maxAgeS: doc.maxAgeS };
    case 'comm_loss':
      return { ...base, type: 'comm_loss' };
    case 'data_health':
      return { ...base, type: 'data_health', minPct: doc.minPct, windowMin: doc.windowMin };
    case 'counter_reset':
      return { ...base, type: 'counter_reset' };
    case 'demand_mdi':
      return defined({
        ...base,
        type: 'demand_mdi' as const,
        tagKey: doc.tagKey,
        warnPct: doc.warnPct,
        highPct: doc.highPct,
        warnPriority: doc.warnPriority,
        highPriority: doc.highPriority,
      });
    case 'pf_min':
      return defined({
        ...base,
        type: 'pf_min' as const,
        min: doc.min,
        lagOnly: doc.lagOnly,
        minLoadKw: doc.minLoadKw,
        deadband: doc.deadband,
      });
    case 'derived_threshold':
      return defined({
        ...base,
        type: 'derived_threshold' as const,
        metric: doc.metric,
        levels: doc.levels,
        deadband: doc.deadband,
        unit: doc.unit,
      });
  }
}

export type DocParse = { ok: true; doc: AlarmRuleDoc } | { ok: false; error: string };

/** Parses the stored document of a non-legacy rule (null when it no longer matches the schema). */
export function parseRuleDoc(doc: Record<string, unknown>): DocParse {
  const r = AlarmRuleDocSchema.safeParse(doc);
  return r.success
    ? { ok: true, doc: r.data }
    : {
        ok: false,
        error: r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      };
}

export { refsSignature };

/**
 * A demand rule over several incomers becomes one rule that sums them: `deviceIds` keeps the first (identity and
 * name of the alarm), `sumDeviceIds` lists all. One incomer or any other rule type stays as it is.
 */
export function sumDemand(r: EngineRule): EngineRule {
  if (r.type !== 'demand_mdi' || r.deviceIds.length < 2) return r;
  return { ...r, deviceIds: [r.deviceIds[0]!], sumDeviceIds: [...r.deviceIds] };
}
