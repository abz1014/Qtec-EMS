import { ENERGY_HELD_TEXT } from '@qtech-ems/contracts';
import type { EnginePriority, EngineRule, RuleBase } from './state';

/** Ids of the built-in rules (they ship enabled, in code; only priority and enabled are editable). */
export const SYSTEM_RULE_IDS = {
  commLost: 'sys.comm_lost',
  liveSource: 'sys.live_source',
  stale: 'sys.stale',
  dataHealth: 'sys.data_health',
  counterReset: 'sys.counter_reset',
  collectorRestarted: 'sys.collector_restarted',
  collectorStopped: 'sys.collector_stopped',
  enginePaused: 'sys.engine_paused',
  writeFailures: 'sys.write_failures',
  chattering: 'sys.chattering',
  ruleUnresolved: 'sys.rule_unresolved',
  demandPeakReset: 'sys.demand_peak_reset',
  lineDown: 'sys.line_down',
  lineGap: 'sys.line_gap',
  partialRead: 'sys.partial_read',
  energyHeld: 'sys.energy_held',
} as const;

/** A stored override row: the only fields an engineer may change on a built-in rule. */
export interface SystemRuleOverride {
  ruleId: string;
  priority?: EnginePriority;
  enabled?: boolean;
}

export interface SystemRuleInput {
  siteId: string;
  /** Every metered, non-retired device of the site (scope "all"). */
  allDeviceIds: readonly string[];
  overrides?: readonly SystemRuleOverride[];
  /** Stale threshold: at least 3 x the fast poll (default 2 s), so 30 s unless the host says otherwise. */
  staleMaxAgeS?: number;
}

export function buildSystemRules(input: SystemRuleInput): EngineRule[] {
  const base = (
    id: string,
    name: string,
    priority: EnginePriority,
    over: Partial<RuleBase> = {},
  ): RuleBase => ({
    id,
    name,
    enabled: true,
    category: 'system_health',
    priority,
    siteId: input.siteId,
    deviceIds: [],
    delayOnS: 0,
    delayOffS: 0,
    builtIn: true,
    ...over,
  });
  const all = input.allDeviceIds;
  const rules: EngineRule[] = [
    {
      ...base(SYSTEM_RULE_IDS.commLost, 'Meter communication lost', 'high', {
        deviceIds: all,
        delayOnS: 15,
      }),
      type: 'comm_loss',
    },
    {
      ...base(SYSTEM_RULE_IDS.liveSource, 'Live data source unavailable', 'high', { delayOnS: 5 }),
      type: 'system',
      check: 'upstream_down',
    },
    {
      ...base(SYSTEM_RULE_IDS.stale, 'Stale values', 'low', { deviceIds: all, delayOnS: 10 }),
      type: 'stale',
      tagKey: '*',
      maxAgeS: input.staleMaxAgeS ?? 30,
    },
    {
      ...base(SYSTEM_RULE_IDS.dataHealth, 'Data health below 90 % (1 h)', 'medium', {
        deviceIds: all,
      }),
      type: 'data_health',
      minPct: 90,
      windowMin: 60,
    },
    {
      ...base(SYSTEM_RULE_IDS.counterReset, 'Counter reset', 'low', {
        deviceIds: all,
        category: 'diagnostics',
      }),
      type: 'counter_reset',
    },
    {
      ...base(SYSTEM_RULE_IDS.collectorRestarted, 'Collector restarted', 'info'),
      type: 'system',
      check: 'collector_restart',
    },
    {
      ...base(SYSTEM_RULE_IDS.collectorStopped, 'Collector stopped', 'medium'),
      type: 'system',
      check: 'collector_stop',
    },
    {
      ...base(SYSTEM_RULE_IDS.enginePaused, 'Alarm evaluation paused', 'info'),
      type: 'system',
      check: 'engine_paused',
    },
    {
      ...base(SYSTEM_RULE_IDS.writeFailures, 'Alarm write failures', 'high'),
      type: 'system',
      check: 'write_failures',
    },
    {
      ...base(SYSTEM_RULE_IDS.chattering, 'Alarm chattering', 'info'),
      type: 'system',
      check: 'chattering',
    },
    {
      ...base(SYSTEM_RULE_IDS.ruleUnresolved, 'Rule has no meters to evaluate', 'info'),
      type: 'system',
      check: 'rule_unresolved',
    },
    {
      // M6: the meter's peak demand register dropped by more than 50 %, i.e. it was reset.
      ...base(SYSTEM_RULE_IDS.demandPeakReset, 'Demand peak reset', 'info', {
        deviceIds: all,
        category: 'diagnostics',
      }),
      type: 'system',
      check: 'demand_peak_reset',
    },
    {
      // F-12a: every meter behind one gateway or serial line stopped answering (collector events line_down / line_restored).
      ...base(SYSTEM_RULE_IDS.lineDown, 'Line or gateway down', 'high'),
      type: 'system',
      check: 'line_down',
    },
    {
      // F-12a (owner answer G3): the data-health alarms the line outage caused, folded into ONE record per line.
      // Low and informational (owner answer 2026-12-18 part 2, question 1): no notification, not in the badge counts.
      ...base(SYSTEM_RULE_IDS.lineGap, 'Data gap after line outage', 'low'),
      type: 'system',
      check: 'line_gap',
    },
    {
      // F-12b (owner answer G2): some register groups of a meter keep failing while others answer.
      ...base(SYSTEM_RULE_IDS.partialRead, 'Partial read', 'medium'),
      type: 'system',
      check: 'partial_read',
    },
    {
      // N-42 (owner answer 42): one per meter while a jump of its energy counters waits for a review; never a message.
      ...base(SYSTEM_RULE_IDS.energyHeld, ENERGY_HELD_TEXT, 'medium'),
      type: 'system',
      check: 'energy_held',
    },
  ];
  return applySystemOverrides(rules, input.overrides ?? []);
}

/** Apply stored override rows; anything but `priority` and `enabled` is ignored. */
export function applySystemOverrides(
  rules: readonly EngineRule[],
  overrides: readonly SystemRuleOverride[],
): EngineRule[] {
  const byId = new Map(overrides.map((o) => [o.ruleId, o]));
  return rules.map((r) => {
    const o = byId.get(r.id);
    if (!o || !r.builtIn) return r;
    return {
      ...r,
      ...(o.priority !== undefined ? { priority: o.priority } : {}),
      ...(o.enabled !== undefined ? { enabled: o.enabled } : {}),
    } as EngineRule;
  });
}
