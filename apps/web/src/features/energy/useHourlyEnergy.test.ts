import { describe, expect, it } from 'vitest';
import { hourlyWindows } from './useHourlyEnergy';

const DAY = 86_400_000;
const FROM = Date.parse('2026-11-01T00:00:00+05:00');

describe('hourlyWindows', () => {
  it('is one window for a period of up to 60 days', () => {
    expect(hourlyWindows(FROM, FROM + 30 * DAY)).toEqual([
      { from: '2026-11-01T00:00:00+05:00', to: '2026-12-01T00:00:00+05:00' },
    ]);
  });

  it('cuts a long period into windows of 60 days (the service allows 62 at hour grain)', () => {
    const w = hourlyWindows(FROM, FROM + 365 * DAY);
    expect(w).toHaveLength(7);
    expect(w[0]).toEqual({ from: '2026-11-01T00:00:00+05:00', to: '2026-12-31T00:00:00+05:00' });
    expect(w[1]!.from).toBe(w[0]!.to);
    expect(w.at(-1)!.to).toBe('2027-11-01T00:00:00+05:00');
  });

  it('has none for an empty period', () => {
    expect(hourlyWindows(FROM, FROM)).toEqual([]);
  });
});
