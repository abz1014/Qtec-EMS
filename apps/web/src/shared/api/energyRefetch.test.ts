import { describe, expect, it } from 'vitest';
import {
  LONG_ENERGY_REFETCH_MS,
  OPEN_ENERGY_REFETCH_MS,
  energyRefetchMs,
  isLongRange,
} from './queries';

/** Why the dashboard once showed 3,731 kWh while the device page showed 3,736: a window that includes now never refetched. */
describe('energyRefetchMs', () => {
  const now = Date.parse('2026-12-03T11:52:00Z');
  it('re-reads a window that ends in the future (today, this week, this month) every minute', () => {
    expect(energyRefetchMs('2026-12-04T00:00:00+05:00', undefined, now)).toBe(
      OPEN_ENERGY_REFETCH_MS,
    );
  });
  it('never re-reads a closed window', () => {
    expect(energyRefetchMs('2026-12-03T00:00:00+05:00', undefined, now)).toBe(false);
  });
  it('an explicit interval wins, including false', () => {
    expect(energyRefetchMs('2026-12-04T00:00:00+05:00', false, now)).toBe(false);
    expect(energyRefetchMs('2026-12-03T00:00:00+05:00', 5000, now)).toBe(5000);
  });
  it('an unparsable end does not poll', () => {
    expect(energyRefetchMs('', undefined, now)).toBe(false);
  });
});

describe('"This month" and longer refresh every 5 minutes (C8)', () => {
  const from = (d: string) => `${d}T06:00:00+05:00`;
  const now = Date.parse(from('2026-12-03'));

  it('is long from a month up, February included; a week or a day is not', () => {
    expect(isLongRange(from('2026-12-01'), from('2027-01-01'))).toBe(true);
    expect(isLongRange(from('2027-02-01'), from('2027-03-01'))).toBe(true);
    expect(isLongRange(from('2026-11-04'), from('2026-12-04'))).toBe(true);
    expect(isLongRange(from('2026-01-01'), from('2027-01-01'))).toBe(true);
    expect(isLongRange(from('2026-11-27'), from('2026-12-04'))).toBe(false);
    expect(isLongRange(from('2026-12-03'), from('2026-12-04'))).toBe(false);
  });

  it('an open long window is read every 5 minutes, a short one every minute', () => {
    expect(LONG_ENERGY_REFETCH_MS).toBe(300_000);
    expect(energyRefetchMs(from('2027-01-01'), undefined, now, true)).toBe(300_000);
    expect(energyRefetchMs(from('2026-12-04'), undefined, now, false)).toBe(60_000);
    expect(energyRefetchMs(from('2026-12-01'), undefined, now, true)).toBe(false);
  });
});
