import {
  ALARM_KIND_INFO,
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

/** Stores the default W5 rules the first time a site's rules are needed (never again, even if all are deleted). */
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
  await settings.put(siteId, SEEDED_KEY, { v: 1 });
}
