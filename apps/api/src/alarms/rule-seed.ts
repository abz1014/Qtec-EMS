import { randomUUID } from 'node:crypto';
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
  const demandId = randomUUID();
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
  await settings.put(siteId, SEEDED_KEY, { v: 1 });
}
