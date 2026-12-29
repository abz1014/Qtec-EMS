/**
 * The words of an alarm, shared by the Alarms pages and the diagrams. Kept apart from the Alarms pages' model so
 * that a diagram does not load all of it for one sentence.
 */
import type { AlarmV2Dto } from '@qtech-ems/contracts';
import { fmtNumber } from '@/shared/lib/format';

export const KIND_LABELS: Record<string, string> = {
  voltage_ln: 'Voltage (L-N)',
  frequency: 'Frequency',
  power_factor: 'Power factor',
  demand_mdi: 'Demand / MDI',
  comm_loss: 'Communication loss',
  threshold: 'Threshold',
  rate_of_change: 'Rate of change',
  stale: 'Stale data',
  data_health: 'Data health',
  counter_reset: 'Counter reset',
  pf_min: 'Power factor',
  derived_threshold: 'Derived value',
  system: 'System',
};

export const kindLabel = (a: Pick<AlarmV2Dto, 'ruleType' | 'kind'>): string =>
  KIND_LABELS[a.ruleType] ?? KIND_LABELS[a.kind] ?? a.ruleType ?? a.kind;

/** Message: the API's `detail.message` when it sends one, else built from the rule and direction. */
export function alarmMessage(a: AlarmV2Dto): string {
  const m = a.detail?.['message'];
  if (typeof m === 'string' && m) return m;
  // N-12: the rule text of a two-level limit ends in its level; say it after the message
  const level = / \((?:warning|alarm)\)$/.exec(a.ruleName ?? '')?.[0];
  if (level)
    return `${alarmMessage({ ...a, ruleName: a.ruleName.slice(0, -level.length) })}${level}`;
  const low = a.direction === 'low';
  const phase = typeof a.detail?.['phase'] === 'string' ? ` (phase ${a.detail['phase']})` : '';
  switch (a.ruleType || a.kind) {
    case 'comm_loss':
      return 'No response from meter (timeout)';
    case 'voltage_ln':
      return `Voltage L-N ${low ? 'low' : 'high'}${phase}`;
    case 'frequency':
      return `Frequency ${low ? 'low' : 'high'}`;
    case 'power_factor':
    case 'pf_min':
      return a.threshold !== null
        ? `Power factor below ${fmtNumber(a.threshold, 2)}`
        : 'Power factor low';
    case 'demand_mdi':
      return 'Demand above limit';
    case 'system':
      // a built-in check has no high or low: its rule text says it all
      return a.ruleName || kindLabel(a);
    default:
      return `${a.ruleName || kindLabel(a)} ${low ? 'low' : 'high'}`;
  }
}
