import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CALENDAR_RULE } from '@qtech-ems/contracts';
import { PeriodCutContext, periodOptionLabel, todayWithStart } from './periodCut';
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
  it('names the day start on the Today option, and only there', () => {
    expect(periodOptionLabel('today', cut)).toBe('Today (since 06:00)');
    expect(periodOptionLabel('today', seven)).toBe('Today (since 07:00)');
    expect(periodOptionLabel('yesterday', cut)).toBe('Yesterday');
    expect(periodOptionLabel('today', null)).toBe('Today');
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
