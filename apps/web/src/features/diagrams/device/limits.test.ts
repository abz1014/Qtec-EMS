import { describe, expect, it } from 'vitest';
import {
  average,
  band,
  currentStatus,
  dayExtremes,
  deviationText,
  deviceLimits,
  pfStatus,
  phaseRows,
  rangeStatus,
} from './limits';
import type { Readings } from './readings';

describe('deviceLimits', () => {
  it('uses flagged defaults without metadata', () => {
    const l = deviceLimits(undefined);
    expect(l.vln).toEqual({ value: 230, source: 'default' });
    expect(l.vll.value).toBe(400);
    expect(l.rated).toBeNull();
    expect(l.pfMin.value).toBe(0.9);
    expect([l.freqNominal.value, l.freqTol.value]).toEqual([50, 0.5]);
  });
  it("takes the meter's own value, then the site's, then the built-in one", () => {
    const meta = { nominal: 120 };
    const site = { vlnNominalV: 240, pfAlarmMin: 0.95, vUnbalanceAlarmPct: null };
    const l = deviceLimits([{ key: 'v_an', unit: 'V', is_counter: false, meta }], site);
    expect(l.vln).toEqual({ value: 120, source: 'device' });
    expect(l.pfMin).toEqual({ value: 0.95, source: 'site' });
    expect(l.vUnbalanceMax).toEqual({ value: 2, source: 'default' });
    expect(deviceLimits([], site).vln).toEqual({ value: 240, source: 'site' });
    expect(deviceLimits([], site).vll).toEqual({ value: 400, source: 'default' });
  });
  it('prefers device metadata', () => {
    const l = deviceLimits([
      { key: 'v_an', unit: 'V', is_counter: false, meta: { nominal: 240, tolerance_pct: 5 } },
      { key: 'i_b', unit: 'A', is_counter: false, meta: { rated: 800 } },
    ]);
    expect(l.vln).toEqual({ value: 240, source: 'device' });
    expect(l.vTolPct.value).toBe(5);
    expect(l.rated).toEqual({ value: 800, source: 'device' });
  });
});

describe('reference rules', () => {
  it('shows deviation only above 2 %', () => {
    expect(deviationText(232, 230)).toBeNull();
    expect(deviationText(234.6, 230)).toBeNull(); // exactly 2 %
    expect(deviationText(245, 230)).toBe('+6.5 % vs nominal');
    expect(deviationText(220, 230)).toBe('−4.3 % vs nominal');
    expect(deviationText(null, 230)).toBeNull();
  });
  it('classifies against limits', () => {
    const [lo, hi] = band(230, 10);
    expect([lo, hi]).toEqual([207, 253]);
    expect(rangeStatus(230, lo, hi)).toBe('ok');
    expect(rangeStatus(260, lo, hi)).toBe('bad');
    expect(rangeStatus(null, lo, hi)).toBeNull();
    expect(currentStatus(100, null)).toBeNull();
    expect(currentStatus(95, 100)).toBe('warn');
    expect(currentStatus(101, 100)).toBe('bad');
    expect(pfStatus(0.85, 0.9)).toBe('bad');
    expect(pfStatus(-0.95, 0.9)).toBe('ok');
  });
});

describe('phase helpers', () => {
  const rd = (value: number | null, quality = 0) => ({ value, quality, time: 't', unit: null });
  it('never turns bad readings into numbers', () => {
    const r: Readings = { v_an: rd(230), v_bn: rd(0, 3), i_a: rd(10) };
    const rows = phaseRows(r);
    expect(rows[0]!.vln).toBe(230);
    expect(rows[1]!.vln).toBeNull();
    expect(rows[2]!.vlnQ).toBe(2); // missing tag = no communication
    expect(average([230, null, 232])).toBe(231);
    expect(average([null])).toBeNull();
  });
  it('takes extremes from bucket min and max', () => {
    expect(
      dayExtremes([
        { min: 230, max: 240, nGood: 3 },
        { min: null, max: null, nGood: 0 },
        { min: 225, max: 236, nGood: 2 },
      ]),
    ).toEqual({ min: 225, max: 240 });
    expect(dayExtremes([{ min: null, max: null, nGood: 0 }])).toBeNull();
    expect(dayExtremes(undefined)).toBeNull();
  });
  it('merges the live value so max >= current >= min', () => {
    const pts = [{ min: 225, max: 240, nGood: 3 }];
    expect(dayExtremes(pts, 251)).toEqual({ min: 225, max: 251 });
    expect(dayExtremes(pts, 210)).toEqual({ min: 210, max: 240 });
    expect(dayExtremes(pts, 230)).toEqual({ min: 225, max: 240 });
    expect(dayExtremes(undefined, 230)).toEqual({ min: 230, max: 230 });
    expect(dayExtremes([{ min: null, max: null, nGood: 0 }], null)).toBeNull();
  });
});
