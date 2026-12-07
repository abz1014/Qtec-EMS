import { describe, expect, it } from 'vitest';
import {
  lineToLine,
  netEnergy,
  neutralCurrent,
  percentLoad,
  thdTrendKeys,
  unbalancePct,
} from './model';

describe('device page maths', () => {
  it('derives line-to-line voltage from phasors', () => {
    expect(lineToLine(229.5, 228)).toBeCloseTo(396.2, 1);
  });
  it('unbalance is max deviation over mean', () => {
    expect(unbalancePct([100, 100, 100])).toBe(0);
    expect(unbalancePct([90, 100, 110])).toBeCloseTo(10, 5);
    expect(unbalancePct([100, null, null])).toBeNull();
  });
  it('neutral current of a balanced set is zero', () => {
    expect(neutralCurrent([100, 100, 100])).toBeCloseTo(0, 6);
    expect(neutralCurrent([201.3, 205.9, 213.6])).toBeCloseTo(10.8, 0);
  });
  it('% load needs a positive rated current', () => {
    expect(percentLoad(150, 300)).toBe(50);
    expect(percentLoad(150, null)).toBeNull();
    expect(percentLoad(150, 0)).toBeNull();
    expect(percentLoad(null, 300)).toBeNull();
  });
  it('net energy flags a missing export counter', () => {
    expect(netEnergy(1000, 200, true)).toEqual({ kwh: 800, incomplete: false, note: null });
    expect(netEnergy(1000, null, false).note).toBe('export_missing');
    expect(netEnergy(1000, null, true).note).toBe('export_pending');
    expect(netEnergy(null, 5, true)).toEqual({
      kwh: null,
      incomplete: true,
      note: 'import_missing',
    });
  });
  it('picks THD trend keys from what the meter reports', () => {
    expect(thdTrendKeys(['p_total'])).toEqual({ voltage: null, current: null });
    expect(thdTrendKeys(['thd_v_an', 'thd_i_a'])).toEqual({
      voltage: 'thd_v_an',
      current: 'thd_i_a',
    });
  });
});
