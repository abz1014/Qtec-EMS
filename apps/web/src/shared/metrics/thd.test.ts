import { describe, expect, it } from 'vitest';
import { NOT_MEASURED, formatThd, isThdReported, thdText } from './thd';

describe('THD display rule', () => {
  it('detects THD in tag keys, latest values and series points', () => {
    expect(isThdReported(['i_a', 'thd_v_ln'])).toBe(true);
    expect(isThdReported(['i_a', 'p_total'])).toBe(false);
    expect(isThdReported([])).toBe(false);
    expect(isThdReported({ i_a: 5, thd_i_a: 7.5 })).toBe(true);
    expect(isThdReported({ i_a: 5, thd_i_a: null })).toBe(false);
    expect(isThdReported({ i_a: 5 })).toBe(false);
    expect(isThdReported([null, null])).toBe(false);
    expect(isThdReported([null, 2.5])).toBe(true);
  });
  it('shows "Not measured" instead of a value, a zero or an error', () => {
    expect(formatThd(2.456)).toBe(2.46);
    expect(formatThd(0)).toBe(0); // a measured zero is a value
    expect(formatThd(null)).toBe(NOT_MEASURED);
    expect(formatThd(undefined)).toBe('Not measured');
    expect(formatThd(Number.NaN)).toBe('Not measured');
    expect(thdText(3.1)).toBe('3.1 %');
    expect(thdText(null)).toBe('Not measured');
  });
});
