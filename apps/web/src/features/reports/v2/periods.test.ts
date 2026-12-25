import { presetText } from './periods';
import { REPORT_PRESET_OPTIONS } from './periods';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CALENDAR_RULE, type PeriodCut } from '@qtech-ems/contracts';
import { toSiteIso } from '@/features/energy/model';
import {
  clampToToday,
  effectiveRollup,
  isWholeWeek,
  isoWeek,
  periodName,
  rangeText,
  reportRange,
} from './periods';

// 21:16 PKT on Thursday 3 Dec 2026, the mockup's frozen clock.
const NOW = Date.parse('2026-12-03T21:16:29+05:00');
const site = (iso: string) => Date.parse(`${iso}T00:00:00+05:00`);

describe('report periods (PKT, Monday weeks)', () => {
  it('last 30 days runs 04 Nov to 03 Dec like the mockup', () => {
    const r = reportRange('last_30d', NOW)!;
    expect(r.from).toBe(site('2026-11-04'));
    expect(r.to).toBe(site('2026-12-04'));
    expect(rangeText(r.from, r.to)).toBe('04 Nov 2026 to 03 Dec 2026');
  });

  it('a running month stops at the end of today for display and queries', () => {
    const r = reportRange('this_month', NOW)!;
    expect(r.to).toBe(site('2027-01-01'));
    const c = clampToToday(r, NOW);
    expect(c).toEqual({ from: site('2026-12-01'), to: site('2026-12-04') });
    expect(toSiteIso(c.to)).toBe('2026-12-04T00:00:00+05:00');
  });

  it('Last month is the previous calendar month, also across the year', () => {
    expect(reportRange('last_month', NOW)).toEqual({
      from: site('2026-11-01'),
      to: site('2026-12-01'),
    });
    expect(reportRange('last_month', site('2027-01-03'))).toEqual({
      from: site('2026-12-01'),
      to: site('2027-01-01'),
    });
  });

  it('custom takes inclusive site dates and rejects an end before the start', () => {
    const r = reportRange('custom', NOW, { from: '2026-11-23', to: '2026-11-29' })!;
    expect(r).toEqual({ from: site('2026-11-23'), to: site('2026-11-30') });
    expect(reportRange('custom', NOW, { from: '2026-11-29', to: '2026-11-23' })).toBeNull();
  });

  it('weeks start on Monday: 23 Nov 2026 is the start of ISO week 48', () => {
    expect(isoWeek(site('2026-11-23'))).toEqual({ year: 2026, week: 48 });
    expect(isoWeek(site('2026-11-29'))).toEqual({ year: 2026, week: 48 });
    expect(isoWeek(site('2026-11-22'))).toEqual({ year: 2026, week: 47 });
    // the year boundary belongs to the week's Thursday
    expect(isoWeek(site('2027-01-01'))).toEqual({ year: 2026, week: 53 });
    expect(isoWeek(site('2024-12-30'))).toEqual({ year: 2025, week: 1 });
  });

  it('names a Monday to Sunday custom range "Week 48", any other range by its dates', () => {
    const week = { from: site('2026-11-23'), to: site('2026-11-30') };
    expect(isWholeWeek(week)).toBe(true);
    expect(periodName('custom', week)).toBe('Week 48');
    const sunToSat = { from: site('2026-11-22'), to: site('2026-11-29') };
    expect(isWholeWeek(sunToSat)).toBe(false);
    expect(periodName('custom', sunToSat)).toBe('22 Nov 2026 to 28 Nov 2026');
    expect(periodName('last_month', week)).toBe('Last Month');
  });

  it('hourly rollup is limited to 7 days', () => {
    const day = { from: site('2026-12-01'), to: site('2026-12-02') };
    const week = { from: site('2026-11-23'), to: site('2026-11-30') };
    const long = { from: site('2026-11-04'), to: site('2026-12-04') };
    expect(effectiveRollup(day, 'hour')).toBe('hour');
    expect(effectiveRollup(week, 'hour')).toBe('hour');
    expect(effectiveRollup(long, 'hour')).toBe('day');
    expect(effectiveRollup(long, 'month')).toBe('month');
  });
});

describe('report periods on the production day (F-1c)', () => {
  const cut: PeriodCut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
  const at = (iso: string, h = 6) => Date.parse(`${iso}T${String(h).padStart(2, '0')}:00:00+05:00`);

  it('Today, Yesterday, This week and This month start at the day start and carry the calendar', () => {
    expect(reportRange('today', NOW, undefined, cut)).toEqual({
      from: at('2026-12-03'),
      to: at('2026-12-04'),
      cut,
    });
    expect(reportRange('yesterday', NOW, undefined, cut)!.from).toBe(at('2026-12-02'));
    // the week starts on Monday at the day start
    expect(reportRange('this_week', NOW, undefined, cut)!.from).toBe(at('2026-11-30'));
    expect(reportRange('this_month', NOW, undefined, cut)!.from).toBe(at('2026-12-01'));
    expect(reportRange('last_month', NOW, undefined, cut)).toEqual({
      from: at('2026-11-01'),
      to: at('2026-12-01'),
      cut,
    });
  });

  it('Last 7 and 30 days, This year and a custom range stay on midnights', () => {
    expect(reportRange('last_7d', NOW, undefined, cut)).toEqual(reportRange('last_7d', NOW));
    expect(reportRange('last_30d', NOW, undefined, cut)!.cut).toBeUndefined();
    expect(reportRange('this_year', NOW, undefined, cut)!.from).toBe(site('2026-01-01'));
    expect(reportRange('custom', NOW, { from: '2026-11-30', to: '2026-12-03' }, cut)).toEqual({
      from: site('2026-11-30'),
      to: site('2026-12-04'),
    });
  });

  it('the Demand report keeps midnight', () => {
    expect(reportRange('this_week', NOW, undefined, cut, 'demand_mdi')).toEqual({
      from: site('2026-11-30'),
      to: site('2026-12-07'),
    });
  });

  it('a running period stops at the end of the running production day', () => {
    const c = clampToToday(reportRange('this_week', NOW, undefined, cut)!, NOW);
    expect(c.to).toBe(at('2026-12-04'));
    expect(c.cut).toBe(cut);
    expect(rangeText(c.from, c.to)).toBe('30 Nov 2026 06:00 to 04 Dec 2026 06:00');
    // before the day start the running day is the one that began yesterday
    const early = Date.parse('2026-12-04T03:00:00+05:00');
    expect(clampToToday(reportRange('today', early, undefined, cut)!, early).to).toBe(
      at('2026-12-04'),
    );
  });

  it('without a calendar it is the midnight period of old', () => {
    expect(reportRange('this_week', NOW)).toEqual({
      from: site('2026-11-30'),
      to: site('2026-12-07'),
    });
  });
});

describe('Last week (owner answer 6)', () => {
  it('is in the period list after This week and runs Monday to Monday at the day start', () => {
    const values = REPORT_PRESET_OPTIONS.map((o) => o.value);
    expect(values[values.indexOf('this_week') + 1]).toBe('last_week');
    expect(presetText('last_week')).toBe('Last Week');
    const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
    const r = reportRange('last_week', Date.parse('2026-12-09T10:00:00+05:00'), undefined, cut)!;
    expect([r.from, r.to]).toEqual([
      Date.parse('2026-11-30T06:00:00+05:00'),
      Date.parse('2026-12-07T06:00:00+05:00'),
    ]);
  });
});
