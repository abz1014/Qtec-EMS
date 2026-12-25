import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CALENDAR_RULE } from '@qtech-ems/contracts';
import { PeriodCutContext, todayWithStart } from './periodCut';
import { PeriodSelect } from './PeriodSelect';
import { periodSubtitle } from './periodText';

const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
const seven = {
  rules: [
    {
      effectiveFrom: null,
      dayStart: '07:00',
      shifts: [{ name: 'A', start: '07:00', lengthMinutes: 1440 }],
    },
  ],
  timeZone: 'Asia/Karachi',
};

describe('period labels with the production day (F-1b)', () => {
  it('names the day start of the site, and nothing without a calendar', () => {
    expect(todayWithStart(cut)).toBe('Today (since 06:00)');
    expect(todayWithStart(seven)).toBe('Today (since 07:00)');
    expect(todayWithStart(null)).toBeNull();
  });

  it('the period dropdown keeps "Today" as its text and names the day start in its tooltip', () => {
    render(
      <PeriodCutContext.Provider value={cut}>
        <PeriodSelect periods={['today', 'yesterday']} value="today" onChange={() => {}} />
      </PeriodCutContext.Provider>,
    );
    expect(screen.getByRole('option', { name: 'Today' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Yesterday' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Period' })).toHaveAttribute(
      'title',
      'Today (since 06:00)',
    );
  });

  it('without a calendar the dropdown is as before', () => {
    render(<PeriodSelect periods={['today']} value="today" onChange={() => {}} />);
    expect(screen.getByRole('option', { name: 'Today' })).toBeInTheDocument();
  });

  it('the range line follows the production day: at 03:00 it still shows the day that began yesterday', () => {
    const at = Date.parse('2026-12-03T22:00:00Z'); // 03:00 PKT on 4 Dec
    expect(periodSubtitle('today', at, false, cut)).toMatch(/^03 Dec 2026/);
    expect(periodSubtitle('today', at, false)).toMatch(/^04 Dec 2026/);
  });
});

describe('range text labels a production day by the date it starts (F-1b)', () => {
  const at = (iso: string) => Date.parse(iso);
  it('yesterday is one date, not "17 Dec – 18 Dec"', () => {
    expect(periodSubtitle('yesterday', at('2026-12-18T10:00:00+05:00'), false, cut)).toBe(
      '17 Dec 2026',
    );
  });
  it('last month ends on its own last day, not on the 1st', () => {
    expect(periodSubtitle('last_month', at('2026-12-18T10:00:00+05:00'), false, cut)).toBe(
      '01 Nov 2026 – 30 Nov 2026',
    );
  });
  it('today at 03:00 is the single date the production day started on', () => {
    expect(periodSubtitle('today', at('2026-12-18T03:00:00+05:00'), false, cut)).toBe(
      '17 Dec 2026',
    );
  });
  it('this month runs from the 1st to the production day it is in', () => {
    expect(periodSubtitle('this_month', at('2026-12-18T03:00:00+05:00'), false, cut)).toBe(
      '01 Dec 2026 – 17 Dec 2026',
    );
  });
  it('the last 7 days are production days too: at 03:00 they end on the day still running (C3)', () => {
    const at3 = at('2026-12-18T03:00:00+05:00');
    expect(periodSubtitle('last_7d', at3, false, cut)).toBe('11 Dec 2026 – 17 Dec 2026');
    expect(periodSubtitle('last_7d', at3, false)).toBe('12 Dec 2026 – 18 Dec 2026');
  });
});
