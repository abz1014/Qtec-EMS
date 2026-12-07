import type { AlarmRuleV2Dto } from '@qtech-ems/contracts';

/** Rule documents of the mock API (v2 `/alarms/rules`): one demand rule that sums every incomer. */
const seed = (): AlarmRuleV2Dto[] => [
  {
    id: 'mock-demand-site',
    siteId: 'site1',
    name: 'Site demand (MDI)',
    type: 'demand_mdi',
    category: 'energy',
    enabled: true,
    priority: 'high',
    scopeNodeId: null,
    doc: {
      schemaVersion: 1,
      type: 'demand_mdi',
      name: 'Site demand (MDI)',
      enabled: true,
      priority: 'high',
      scope: { kind: 'all' },
      delayOnS: 0,
      delayOffS: 0,
      warnPct: 90,
      highPct: 100,
    },
    revision: 1,
    builtIn: false,
    legacy: false,
    updatedAt: '2026-12-01T09:00:00.000Z',
  },
];

let docs: AlarmRuleV2Dto[] = seed();

export const mockRuleDocs = (): AlarmRuleV2Dto[] => docs;
export const setMockRuleDocs = (next: AlarmRuleV2Dto[]): void => {
  docs = next;
};
/** Test helper: back to the seeded rule documents. */
export function resetMockRuleDocs(): void {
  docs = seed();
}
