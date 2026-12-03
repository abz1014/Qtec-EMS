import { COMPARE_PRESETS, type CompareMode, type PeriodPreset } from '@qtech-ems/contracts';

export interface PeriodCompareState {
  period: PeriodPreset;
  compare: CompareMode;
  /** Why the Compare control is fixed, or undefined when it is free. */
  compareLockedReason?: string;
}

/**
 * Period and Compare cannot contradict: a "X over Y" period is a comparison by definition, so Compare is
 * forced to "previous" and locked with a reason.
 */
export function normalizePeriodCompare(
  period: PeriodPreset,
  compare: CompareMode,
): PeriodCompareState {
  if (COMPARE_PRESETS.includes(period)) {
    return {
      period,
      compare: 'previous',
      compareLockedReason: 'This period already compares with the previous one.',
    };
  }
  return { period, compare };
}
