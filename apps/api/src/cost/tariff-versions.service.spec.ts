import { parseVersionStart } from './tariff-versions.service';

describe('parseVersionStart', () => {
  const iso = (s: string) => parseVersionStart(s).toISOString();

  it('a date is site midnight (+05:00)', () => {
    expect(iso('2026-11-10')).toBe('2026-11-09T19:00:00.000Z');
  });

  it('a date-time without an offset is site time; with an offset it is that instant', () => {
    expect(iso('2026-11-10T12:00')).toBe('2026-11-10T07:00:00.000Z');
    expect(iso('2026-11-10T12:00:00+05:00')).toBe('2026-11-10T07:00:00.000Z');
    expect(iso('2026-11-10T07:00:00Z')).toBe('2026-11-10T07:00:00.000Z');
    expect(iso('2026-11-10T12:00:00.000+05:00')).toBe('2026-11-10T07:00:00.000Z');
  });

  it.each([
    '2026-02-30',
    '2026-02-30T00:00',
    '2026-13-01',
    '2026-11-10T24:00',
    '2026-11-10T12:60',
    '0001-01-01',
    '0001-01-01T00:00',
    '2101-01-01',
    '2026-11-10T12:30',
    '2026-11-10T12:00:30',
    '2026-11-10T12:00:00+05:30',
    '2026-11-10 12:00',
    'soon',
  ])('refuses %s with 400', (bad) => {
    expect(() => parseVersionStart(bad)).toThrow(/effectiveFrom/);
  });
});
