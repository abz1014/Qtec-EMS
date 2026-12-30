import { describe, expect, it, vi } from 'vitest';
import {
  EM_DASH,
  fmtAmps,
  fmtHz,
  fmtKw,
  fmtKwh,
  fmtNumber,
  fmtPf,
  fmtSignedPct,
  fmtVolts,
  whToKwh,
} from './format';

describe('formatters', () => {
  it('never renders missing values as zero', () => {
    expect(fmtNumber(null)).toBe(EM_DASH);
    expect(fmtNumber(undefined)).toBe(EM_DASH);
    expect(fmtNumber(NaN)).toBe(EM_DASH);
    expect(fmtKw(null).text).toBe(EM_DASH);
    expect(fmtVolts(null).text).toBe(EM_DASH);
  });
  it('formats units and precision', () => {
    expect(fmtKw(1234.56)).toEqual({ text: '1,234.6', unit: 'kW' });
    expect(fmtAmps(12.34)).toEqual({ text: '12.3', unit: 'A' });
    expect(fmtHz(49.987)).toEqual({ text: '49.99', unit: 'Hz' });
    expect(fmtVolts(230.04).unit).toBe('V');
  });
  it('keeps a real zero as 0', () => {
    expect(fmtKw(0).text).toBe('0.0');
  });
  it('switches kWh to MWh above 10 000', () => {
    expect(fmtKwh(842.4)).toEqual({ text: '842', unit: 'kWh' });
    expect(fmtKwh(12_500)).toEqual({ text: '12.50', unit: 'MWh' });
    expect(fmtKwh(null).text).toBe(EM_DASH);
  });
  it('formats power factor with lead/lag', () => {
    expect(fmtPf(0.973, 0)).toEqual({ text: '0.97', unit: 'lag' });
    expect(fmtPf(-0.95, 1)).toEqual({ text: '0.95', unit: 'lead' });
    expect(fmtPf(0.9, null)).toEqual({ text: '0.90', unit: '' });
    expect(fmtPf(null, 1).text).toBe(EM_DASH);
  });
  it('converts Wh to kWh', () => {
    expect(whToKwh(2500)).toBe(2.5);
    expect(whToKwh(null)).toBeNull();
  });
  it('never renders negative zero', () => {
    expect(fmtNumber(-0, 1)).toBe('0.0');
    expect(fmtNumber(-0.04, 1)).toBe('0.0');
    expect(fmtNumber(-0.4, 0)).toBe('0');
    expect(fmtNumber(-0.06, 1)).toBe('-0.1');
    expect(fmtKw(-0.001).text).toBe('0.0');
  });
  it('signs percentage changes and drops the sign when they round to zero', () => {
    expect(fmtSignedPct(1.94)).toBe('+1.9%');
    expect(fmtSignedPct(-8.06)).toBe('−8.1%');
    expect(fmtSignedPct(-0.04)).toBe('0.0%');
    expect(fmtSignedPct(0.04)).toBe('0.0%');
    expect(fmtSignedPct(-0)).toBe('0.0%');
    expect(fmtSignedPct(null)).toBe(EM_DASH);
    expect(fmtSignedPct(-1234.5)).toBe('−1,234.5%');
  });
});

describe('fmtNumber with a reused formatter', () => {
  // The expression fmtNumber had before, written out.
  const before = (v: number | null | undefined, digits: number) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return EM_DASH;
    if (Math.abs(v) < 0.5 * 10 ** -digits) v = 0;
    return v.toLocaleString('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  };
  const fixed = [
    0,
    -0,
    1,
    -1,
    0.5,
    -0.5,
    1.005,
    2.5,
    -2.5,
    0.05,
    -0.05,
    0.0005,
    -0.0005,
    0.00049,
    -0.00049,
    1e-12,
    -1e-12,
    999.95,
    -999.95,
    1000,
    1234567.891,
    -1234567.891,
    1e15,
    1e21,
    -1e21,
    1e300,
    Number.MAX_SAFE_INTEGER,
    Number.MAX_VALUE,
    -Number.MAX_VALUE,
    Number.MIN_VALUE,
    NaN,
    Infinity,
    -Infinity,
    null,
    undefined,
  ];
  const spread = Array.from({ length: 2000 }, (_, i) => (i - 1000) * 1.2345 * 10 ** ((i % 9) - 4));

  it('gives exactly the text toLocaleString gave', () => {
    for (const digits of [0, 1, 2, 3]) {
      for (const v of [...fixed, ...spread]) {
        expect(fmtNumber(v, digits), `${v} with ${digits}`).toBe(before(v, digits));
      }
    }
  });

  it('creates no new formatter on repeated calls', () => {
    for (const digits of [0, 1, 2, 3]) fmtNumber(1, digits);
    const made = vi.spyOn(Intl, 'NumberFormat');
    const locale = vi.spyOn(Number.prototype, 'toLocaleString');
    try {
      for (let i = 0; i < 50; i++) for (const digits of [0, 1, 2, 3]) fmtNumber(i * 1.5, digits);
      expect(made).toHaveBeenCalledTimes(0);
      expect(locale).toHaveBeenCalledTimes(0);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
