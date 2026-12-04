import { describe, expect, it } from 'vitest';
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
