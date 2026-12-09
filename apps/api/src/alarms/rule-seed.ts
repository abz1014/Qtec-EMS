import { createHash } from 'node:crypto';
import {
  ALARM_KIND_INFO,
  DEFAULT_DEMAND_RULE_DOC,
  defaultAlarmRules,
  type AlarmCategory,
  type AlarmKind,
} from '@qtech-ems/contracts';
import {
  AlarmRuleRepository,
  DuplicateError,
  type AlarmDbKind,
} from '../app-db/alarm.repositories';
import { SettingsRepository } from '../app-db/app.repositories';

export const SEEDED_KEY = 'alarm_rules_seeded';

/** Fixed namespace of the seeded demand rule id (UUID v5 of the site id under it). */
const DEMAND_SEED_NAMESPACE = '6f1d0a52-3b7e-4c9a-8d41-2e5b7c90a1f3';

/**
 * Id of the seeded demand rule of a site: the same for every seeder, so the engine rebuild and an API read that seed
 * at the same moment create the one rule (the second insert is a duplicate key and is ignored).
 */
export function seededDemandRuleId(siteId: string): string {
  const ns = Buffer.from(DEMAND_SEED_NAMESPACE.replace(/-/g, ''), 'hex');
  const h = createHash('sha1').update(ns).update(siteId, 'utf8').digest();
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

/** Category of a W5 kind (same mapping as the migration backfill). */
export const LEGACY_CATEGORY: Record<AlarmKind, AlarmCategory> = {
  voltage_ln: 'power_quality',
  frequency: 'power_quality',
  power_factor: 'power_quality',
  demand_mdi: 'energy',
  comm_loss: 'system_health',
};

/**
 * Stores the default rules the first time a site's rules are needed (never again, even if all are deleted): the
 * W5 rules, and since B2.6w one document demand rule (the demand rule is no longer a W5 rule).
 */
export async function ensureSeeded(
  siteId: string,
  rules: AlarmRuleRepository,
  settings: SettingsRepository,
): Promise<void> {
  if (await settings.get(siteId, SEEDED_KEY)) return;
  for (const r of defaultAlarmRules()) {
    try {
      await rules.create({
        siteId,
        name: ALARM_KIND_INFO[r.kind].label,
        kind: r.kind as AlarmDbKind,
        category: LEGACY_CATEGORY[r.kind],
        enabled: r.enabled,
        priority: r.priority,
        scopeNodeId: null,
        params: r.params,
        raiseDelayS: r.raiseDelayS,
        clearDelayS: r.clearDelayS,
        doc: null,
        at: new Date(),
      });
    } catch (e) {
      if (!(e instanceof DuplicateError)) throw e;
    }
  }
  // A live demand rule of any kind (W5 row or document, not a system override) means the site already has its one demand
  // rule: a database from before B2.6w can hold a W5 row without the marker. Soft-deleted rows do not count (list() leaves
  // them out).
  const hasDemand = (await rules.list(siteId)).some(
    (r) => r.kind === 'demand_mdi' && !r.isSystemOverride,
  );
  const demandId = seededDemandRuleId(siteId);
  try {
    if (!hasDemand)
      await rules.create({
        id: demandId,
        siteId,
        name: DEFAULT_DEMAND_RULE_DOC.name,
        kind: 'demand_mdi',
        category: DEFAULT_DEMAND_RULE_DOC.category,
        enabled: DEFAULT_DEMAND_RULE_DOC.enabled,
        priority: DEFAULT_DEMAND_RULE_DOC.priority,
        scopeNodeId: null,
        params: {},
        raiseDelayS: DEFAULT_DEMAND_RULE_DOC.delayOnS,
        clearDelayS: DEFAULT_DEMAND_RULE_DOC.delayOffS,
        doc: { ...DEFAULT_DEMAND_RULE_DOC, id: demandId, siteId },
        at: new Date(),
      });
  } catch (e) {
    if (!(e instanceof DuplicateError)) throw e;
  }
  await settings.put(siteId, SEEDED_KEY, { v: 1 });
}
