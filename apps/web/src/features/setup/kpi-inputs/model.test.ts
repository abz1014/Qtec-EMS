import { describe, expect, it } from 'vitest';
import type { KpiDenominator } from '@qtech-ems/contracts';
import {
  enteredAtLabel,
  idForName,
  isValidKpiId,
  parseValue,
  plainNumber,
  valueLabel,
  periodInputOf,
  periodLabel,
  periodStartOf,
  slugKpiId,
  sortEntries,
  validName,
  validUnit,
} from './model';

const e = (over: Partial<KpiDenominator>): KpiDenominator => ({
  id: 'production',
  siteId: 's1',
  name: 'Production',
  unit: 'units',
  periodGrain: 'month',
  periodStart: '2026-11-01T00:00:00+05:00',
  value: 1,
  enteredBy: null,
  enteredAt: null,
  ...over,
});

describe('ids', () => {
  it('slugs a name to the id rule (ASCII letters, digits, _ . -)', () => {
    expect(slugKpiId('Production units')).toBe('production-units');
    expect(slugKpiId('  Floor area (m2)  ')).toBe('floor-area-m2');
    for (const n of ['Fläche', '生産量', 'ürün', 'a/b c', '___', '!!!', 'x'.repeat(200)])
      expect(isValidKpiId(slugKpiId(n)), n).toBe(true);
  });
  it('a name with no A-Z or digit still gets a stable, valid id', () => {
    expect(slugKpiId('生産量')).toBe(slugKpiId('生産量'));
    expect(slugKpiId('生産量')).not.toBe(slugKpiId('面積'));
  });
  it('keeps the id of a known name (any case) and avoids a taken id for a new name', () => {
    const ex = [
      { id: 'production', name: 'Production' },
      { id: 'floor-area', name: 'Floor area' },
    ];
    expect(idForName('  production ', ex)).toBe('production');
    expect(idForName('Floor-area', ex)).toBe('floor-area-2');
    expect(idForName('Headcount', ex)).toBe('headcount');
  });
});

describe('periods', () => {
  const p = { grain: 'month' as const, day: '', month: '11', year: '2026' };
  it('builds the first moment of the period in site time', () => {
    expect(periodStartOf(p)).toEqual({ iso: '2026-11-01T00:00:00+05:00' });
    expect(periodStartOf({ ...p, grain: 'year' })).toEqual({ iso: '2026-01-01T00:00:00+05:00' });
    expect(periodStartOf({ ...p, grain: 'day', day: '2026-02-03' })).toEqual({
      iso: '2026-02-03T00:00:00+05:00',
    });
  });
  it('rejects a bad date, year or month', () => {
    expect(periodStartOf({ ...p, grain: 'day', day: '2026-02-30' })).toHaveProperty('error');
    expect(periodStartOf({ ...p, grain: 'day', day: '' })).toHaveProperty('error');
    expect(periodStartOf({ ...p, year: '26' })).toHaveProperty('error');
    expect(periodStartOf({ ...p, year: '1999' })).toHaveProperty('error');
    expect(periodStartOf({ ...p, month: '13' })).toHaveProperty('error');
  });
  it('labels without a time zone shift', () => {
    expect(periodLabel('month', '2026-11-01T00:00:00+05:00')).toBe('Nov 2026');
    expect(periodLabel('year', '2026-01-01T00:00:00+05:00')).toBe('2026');
    expect(periodLabel('day', '2026-02-03T00:00:00+05:00')).toBe('03 Feb 2026');
    expect(periodInputOf('month', '2026-11-01T00:00:00+05:00')).toMatchObject({
      month: '11',
      year: '2026',
      day: '2026-11-01',
    });
  });
});

describe('values and text', () => {
  it('shows small values with enough digits and edits them as plain digits', () => {
    expect(valueLabel(0.0000004)).toBe('0.0000004');
    expect(valueLabel(0.125)).toBe('0.125');
    expect(valueLabel(1234567.891)).toBe('1,234,567.891');
    expect(plainNumber(1e-7)).toBe('0.0000001');
    expect(plainNumber(1e12)).toBe('1000000000000');
    expect(parseValue(plainNumber(1e-7))).toEqual({ value: 1e-7 });
  });
  it('accepts a positive number only', () => {
    expect(parseValue('1200')).toEqual({ value: 1200 });
    expect(parseValue('1,200.5')).toEqual({ value: 1200.5 });
    expect(parseValue('0.125')).toEqual({ value: 0.125 });
    expect(parseValue('1,234,567')).toEqual({ value: 1234567 });
    for (const bad of ['', '0', '-1', 'abc', '1e999', '1e13', '12 units', 'NaN'])
      expect(parseValue(bad), bad).toHaveProperty('error');
    // only a value that ends in 0 after exactly two decimals is unclear
    for (const bad of ['1.200', '12.500', '12.340', '1.250', '123.450'])
      expect(parseValue(bad), bad).toMatchObject({ error: expect.stringContaining('unclear') });
    for (const ok of ['12.345', '2.345', '1.201', '0.120', '1234.500', '1.20', '1.2'])
      expect(parseValue(ok), ok).toHaveProperty('value');
    // the message never offers the refused text itself
    for (const t of ['1.200', '12.340', '1.250']) {
      const e = (parseValue(t) as { error: string }).error;
      expect(e.replace(`"${t}"`, '')).not.toContain(t);
    }
    expect(parseValue('1.200')).toEqual({
      error: '"1.200" is unclear: it could mean 1,200 or 1.2. Write 1200 or 1.2 to be clear.',
    });
    // malformed grouping, leading zero group, more than one point
    for (const bad of ['0,123', '1,200.5,3', '1,20', '1,2000', '12,34', '1.2.3', '1 200'])
      expect(parseValue(bad), bad).toHaveProperty('error');
    expect(parseValue('1000000000001')).toHaveProperty('error');
  });
  it('checks name and unit lengths', () => {
    expect(validName(' ')).not.toBeNull();
    expect(validName('Fläche')).toBeNull();
    expect(validName('x'.repeat(121))).not.toBeNull();
    expect(validUnit('m²')).toBeNull();
    expect(validUnit('x'.repeat(33))).not.toBeNull();
  });
  it('shows the entered time in site time', () => {
    expect(enteredAtLabel('2026-12-03T09:05:00.000Z')).toBe('03 Dec 2026, 14:05');
    expect(enteredAtLabel(null)).toBe('—');
  });
  it('sorts by name, then newest period first', () => {
    const rows = sortEntries([
      e({ id: 'b', name: 'b', periodStart: '2026-10-01T00:00:00+05:00' }),
      e({ id: 'a', name: 'A', periodStart: '2026-10-01T00:00:00+05:00' }),
      e({ id: 'a', name: 'A', periodStart: '2026-11-01T00:00:00+05:00' }),
    ]);
    expect(rows.map((r) => `${r.id}${r.periodStart.slice(5, 7)}`)).toEqual(['a11', 'a10', 'b10']);
  });
});
