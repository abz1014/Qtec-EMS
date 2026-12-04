/**
 * Pure mappings between the engine vocabulary (B1.7) and the stored / API vocabulary (B1.6): levels, directions,
 * extreme phases, rule ids. No Nest, no I/O.
 */
import { createHash } from 'node:crypto';
import { ALARM_LEVELS, type AlarmLevel, type AlarmPriorityV2 } from '@qtech-ems/contracts';
import type {
  AlarmDbKind,
  AlarmDirection,
  AlarmExtremePhaseDb,
} from '../app-db/alarm.repositories';
import type { EnginePriority, RuleType } from './engine/state';

/** The engine priority and the contracts v2 priority are the same four values. */
export const toPriorityV2 = (p: EnginePriority): AlarmPriorityV2 => p;

/** Engine level -> stored level (`on` = a rule without levels; demand: warn = hi, high = hihi). */
export function dbLevel(ruleType: RuleType, level: string): AlarmLevel {
  if (level === 'on') return '';
  if (ruleType === 'demand_mdi') return level === 'warn' ? 'hi' : level === 'high' ? 'hihi' : '';
  return (ALARM_LEVELS as readonly string[]).includes(level) ? (level as AlarmLevel) : '';
}

/** Stored level -> engine level (inverse of `dbLevel`). */
export function engineLevel(ruleType: RuleType, level: string): string {
  if (level === '') return 'on';
  if (ruleType === 'demand_mdi') return level === 'hi' ? 'warn' : level === 'hihi' ? 'high' : 'on';
  return level;
}

/** Engine direction -> stored direction; `none` (comm loss, stale, ...) is stored as `lost` like W5 comm loss. */
export const dbDirection = (d: 'high' | 'low' | 'none'): AlarmDirection =>
  d === 'none' ? 'lost' : d;
export const engineDirection = (d: AlarmDirection): 'high' | 'low' | 'none' =>
  d === 'lost' ? 'none' : d;

/** The DB only stores L1..L3 as extreme phase; neutral and phase-average readings store none. */
export const dbPhase = (p: string | null): AlarmExtremePhaseDb | null =>
  p === 'L1' || p === 'L2' || p === 'L3' ? p : null;

/** Rule types that exist as DB `kind` values (everything the engine can raise). */
export const dbKind = (ruleType: RuleType): AlarmDbKind => ruleType as AlarmDbKind;

// ---------------------------------------------------------------------------------------------- rule ids

/** Ids of the built-in rules start with this. They are in code, not in `app.alarm_rule`. */
export const SYSTEM_RULE_PREFIX = 'sys.';
export const isSystemRuleId = (id: string): boolean => id.startsWith(SYSTEM_RULE_PREFIX);

/** Stored rule id of a built-in rule: a stable uuid derived from its key (alarm rows reference rules without FK). */
export function systemRuleUuid(systemRuleId: string): string {
  const h = createHash('sha1').update(`qtech-ems:alarm-rule:${systemRuleId}`).digest();
  h[6] = (h[6]! & 0x0f) | 0x50; // version 5
  h[8] = (h[8]! & 0x3f) | 0x80; // variant
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

/**
 * A stored rule can map to several engine rules (a W5 rule whose meters have different template references is
 * split by reference set). Engine ids are `<id>` for the first and `<id>~<n>` for the others.
 */
export const GROUP_SEP = '~';
export const engineRuleId = (baseId: string, group: number): string =>
  group === 0 ? baseId : `${baseId}${GROUP_SEP}${group}`;
export const baseRuleId = (engineId: string): string => {
  const i = engineId.indexOf(GROUP_SEP);
  return i < 0 ? engineId : engineId.slice(0, i);
};
