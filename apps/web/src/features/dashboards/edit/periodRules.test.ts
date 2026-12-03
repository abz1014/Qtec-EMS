import { describe, expect, it } from 'vitest';
import { normalizePeriodCompare } from './periodRules';
import { measurementChoices, measurementLabel } from './measurements';

describe('normalizePeriodCompare', () => {
  it('forces previous for comparison presets and says why', () => {
    const r = normalizePeriodCompare('today_over_yesterday', 'none');
    expect(r.compare).toBe('previous');
    expect(r.compareLockedReason).toMatch(/already compares/);
  });
  it('leaves other presets free', () => {
    expect(normalizePeriodCompare('today', 'none')).toEqual({ period: 'today', compare: 'none' });
  });
});

describe('measurements', () => {
  it('never shows a raw key', () => {
    expect(measurementLabel('e_act_del')).toBe('Active energy delivered');
    expect(measurementLabel('zz_unknown')).toBe('Custom measurement');
  });
  it('hides the field for fixed gadgets', () => {
    expect(measurementChoices('fleet_health')).toBeNull();
    expect(measurementChoices('ranking')?.[0]?.key).toBe('e_act_del');
  });
});
