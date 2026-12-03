import { describe, expect, it } from 'vitest';
import { OPEN_ENERGY_REFETCH_MS, energyRefetchMs } from './queries';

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
