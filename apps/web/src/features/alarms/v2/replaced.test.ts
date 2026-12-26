import { describe, expect, it } from 'vitest';
import { meterReplaced, REPLACED_SHORT, REPLACED_TEXT } from './model';

describe('meter replaced (F-11)', () => {
  it('is said of an ended alarm with that reason only', () => {
    const detail = { clearReason: 'meter_replaced' };
    expect(meterReplaced({ state: 'cleared', detail })).toBe(true);
    expect(meterReplaced({ state: 'active', detail })).toBe(false);
    expect(meterReplaced({ state: 'cleared', detail: { clearReason: 'rule_removed' } })).toBe(
      false,
    );
    expect(REPLACED_SHORT).toBe('Meter replaced');
    expect(REPLACED_TEXT).toContain('Meter replaced');
  });
});
