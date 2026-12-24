import { describe, expect, it } from 'vitest';
import { noDataText } from '@/design';
import { metersOnlineText } from './metersOnline';

describe('meters online wording (answers 23, D5)', () => {
  it('reads "Meters online 11/12"', () => {
    expect(metersOnlineText(11, 12)).toBe('Meters online 11/12');
  });
});

describe('no data text (answer B1)', () => {
  it('quotes the time, or the 30-day horizon when the API says nothing is inside it', () => {
    const n = { since: '2026-12-01T09:00:00Z', message: 'x' };
    expect(noDataText(n, Date.parse('2026-12-01T09:30:00Z'))).toMatch(/^No data received since /);
    expect(noDataText({ ...n, overLookback: true })).toBe('No data received in the last 30 days');
  });
});
