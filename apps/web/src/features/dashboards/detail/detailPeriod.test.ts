import { describe, expect, it } from 'vitest';
import { DEFAULT_CALENDAR_RULE } from '@qtech-ems/contracts';
import {
  MAX_CUSTOM_DAYS,
  customProblem,
  fromPreset,
  parseSiteDate,
  resolveDetailPeriod,
  toDateInput,
  weekCompareAllowed,
} from './detailPeriod';
import { trendsHref } from './trendsLink';

/** Wed 2 Dec 2026 16:25 in Asia/Karachi. */
const NOW = Date.parse('2026-12-02T11:25:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

describe('detail periods (Asia/Karachi)', () => {
  it('today: 24 hourly buckets from site midnight, the current hour in progress', () => {
    const p = resolveDetailPeriod('today', NOW);
    expect(iso(p.current.from)).toBe('2026-12-01T19:00:00.000Z');
    expect(p.buckets).toHaveLength(24);
    expect(p.grain).toBe('hour');
    expect(p.inProgressIndex).toBe(16);
    expect(p.previous).toBeNull();
    expect(p.compareLabel).toBeNull();
  });

  it('compare previous: yesterday for today, last week for this week, last month for this month', () => {
    const t = resolveDetailPeriod('today', NOW, 'previous');
    expect(t.previous?.label).toBe('Yesterday');
    expect(t.compareLabel).toBe('vs yesterday');
    expect(t.shiftMs).toBe(86_400_000);
    const w = resolveDetailPeriod('this_week', NOW, 'previous');
    expect(w.previous?.label).toBe('Last week');
    expect(w.compareLabel).toBe('vs last week');
    expect(w.grain).toBe('day');
    expect(w.buckets).toHaveLength(7);
    const m = resolveDetailPeriod('this_month', NOW, 'previous');
    expect(m.previous?.label).toBe('Last month');
    expect(m.compareLabel).toBe('vs last month');
  });

  it('yesterday is a closed period', () => {
    const p = resolveDetailPeriod('yesterday', NOW, 'previous');
    expect(iso(p.current.from)).toBe('2026-11-30T19:00:00.000Z');
    expect(p.inProgressIndex).toBe(-1);
    expect(p.previous?.label).toBe('Day before');
  });

  it('week compare shifts the same window back seven days, hourly windows only', () => {
    const p = resolveDetailPeriod('today', NOW, 'week');
    expect(p.previous?.label).toBe('Same day last week');
    expect(p.shiftMs).toBe(7 * 86_400_000);
    expect(p.compareLabel).toBe('vs same day last week');
    expect(weekCompareAllowed('today')).toBe(true);
    expect(weekCompareAllowed('last_7d')).toBe(false);
    // a daily period falls back to the preceding window
    expect(resolveDetailPeriod('last_7d', NOW, 'week').previous?.label).toBe('Previous 7 d');
  });

  it('last 24 h ends at the top of the next hour', () => {
    const p = resolveDetailPeriod('last_24h', NOW);
    expect(p.buckets).toHaveLength(24);
    expect(iso(p.current.to)).toBe('2026-12-02T12:00:00.000Z');
  });

  it('custom: inclusive site dates, hourly up to two days, capped at 31 days', () => {
    const one = resolveDetailPeriod('custom', NOW, 'none', {
      from: '2026-11-03',
      to: '2026-11-03',
    });
    expect(one.grain).toBe('hour');
    expect(one.buckets).toHaveLength(24);
    const week = resolveDetailPeriod('custom', NOW, 'previous', {
      from: '2026-11-03',
      to: '2026-11-09',
    });
    expect(week.grain).toBe('day');
    expect(week.buckets).toHaveLength(7);
    expect(week.previous?.label).toBe('Previous 7 d');
    expect(week.inProgressIndex).toBe(-1);
    const long = resolveDetailPeriod('custom', NOW, 'none', {
      from: '2026-01-01',
      to: '2026-12-01',
    });
    expect(long.buckets).toHaveLength(MAX_CUSTOM_DAYS);
  });

  it('validates a custom range', () => {
    expect(customProblem({ from: '2026-11-03', to: '2026-11-09' })).toBeNull();
    expect(customProblem({ from: '', to: '2026-11-09' })).toMatch(/both dates/);
    expect(customProblem({ from: '2026-11-09', to: '2026-11-03' })).toMatch(/before/);
    expect(customProblem({ from: '2026-01-01', to: '2026-12-01' })).toMatch(/at most 31/);
    expect(parseSiteDate('nope')).toBeNull();
    expect(toDateInput(parseSiteDate('2026-11-03')!)).toBe('2026-11-03');
  });

  it('maps a dashboard preset to the detail starting point', () => {
    expect(fromPreset('today_over_yesterday', 'none')).toEqual({
      key: 'today',
      compare: 'previous',
    });
    expect(fromPreset('week_over_week', 'none')).toEqual({ key: 'this_week', compare: 'previous' });
    expect(fromPreset('last_7d', 'previous')).toEqual({ key: 'last_7d', compare: 'previous' });
    expect(fromPreset('this_month', 'none')).toEqual({ key: 'this_month', compare: 'none' });
    expect(fromPreset('this_week_over_last', 'none')).toEqual({
      key: 'this_week',
      compare: 'previous',
    });
  });

  it('has no silent mapping for presets the detail window does not know yet', () => {
    for (const p of ['last_month', 'this_year', 'last_12m_over_prev'] as const)
      expect(fromPreset(p, 'none')).toBeNull();
  });
});

describe('Open in Trends link', () => {
  it('carries the meters, metric and a preset the Trends page knows', () => {
    const today = resolveDetailPeriod('today', NOW);
    expect(trendsHref('e_act_del', ['a', 'b'], today)).toBe(
      '/trends/energy?meters=a%2Cb&metric=e_act_del&preset=today',
    );
    expect(trendsHref('p_total', null, resolveDetailPeriod('last_7d', NOW))).toBe(
      '/trends/energy?preset=7d',
    );
  });

  it('turns periods Trends has no preset for into a custom range', () => {
    const q = new URL(
      trendsHref('e_act_del', ['a'], resolveDetailPeriod('this_week', NOW)),
      'http://x',
    ).searchParams;
    expect(q.get('preset')).toBe('custom');
    expect(q.get('from')).toBe('2026-11-30');
    expect(q.get('to')).toBe('2026-12-06');
  });
});

describe('detail periods on the production day (F-1b)', () => {
  const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
  it('today, yesterday, this week and this month follow the calendar', () => {
    const today = resolveDetailPeriod('today', NOW, 'previous', undefined, cut);
    expect(today.current.from).toBe(Date.parse('2026-12-02T01:00:00Z'));
    expect(today.previous!.from).toBe(Date.parse('2026-12-01T01:00:00Z'));
    expect(today.buckets).toHaveLength(24);
    expect(today.inProgressIndex).toBe(10);
    expect(today.cut).toBe(cut);
    const week = resolveDetailPeriod('this_week', NOW, 'none', undefined, cut);
    expect(week.current.from).toBe(Date.parse('2026-11-30T01:00:00Z')); // Monday 06:00
    expect(week.buckets).toHaveLength(7);
    const month = resolveDetailPeriod('this_month', NOW, 'none', undefined, cut);
    expect(month.current.from).toBe(Date.parse('2026-12-01T01:00:00Z'));
    expect(month.grain).toBe('day');
  });
  it('between midnight and 06:00 today is the day that began yesterday', () => {
    const early = Date.parse('2026-12-01T22:00:00Z'); // 03:00 PKT on 2 Dec
    const p = resolveDetailPeriod('today', early, 'none', undefined, cut);
    expect(p.current.from).toBe(Date.parse('2026-12-01T01:00:00Z'));
    expect(p.inProgressIndex).toBe(21);
  });
  it('last 24 hours is rolling and last 7 / 30 days end with the running production day (C3); without the calendar nothing changes', () => {
    const rolling = resolveDetailPeriod('last_24h', NOW, 'none', undefined, cut).current;
    expect(rolling.to - rolling.from).toBe(86_400_000);
    expect(rolling.to - NOW).toBeLessThanOrEqual(60_000);
    const today = resolveDetailPeriod('today', NOW, 'none', undefined, cut).current;
    for (const [key, n] of [
      ['last_7d', 7],
      ['last_30d', 30],
    ] as const)
      expect(resolveDetailPeriod(key, NOW, 'none', undefined, cut).current).toMatchObject({
        from: today.from - (n - 1) * 86_400_000,
        to: today.to,
      });
    expect(resolveDetailPeriod('today', NOW).current.from).toBe(Date.parse('2026-12-01T19:00:00Z'));
    expect(resolveDetailPeriod('today', NOW).cut).toBeNull();
  });

  it('the running day of a week with a 25 h day is found by the bucket starts, not by whole days from the start', () => {
    // from 10 Dec the day starts at 07:00, so Wed 9 Dec (06:00 to 07:00 next day) is 25 h long
    const c = {
      rules: [
        DEFAULT_CALENDAR_RULE,
        {
          effectiveFrom: '2026-12-10',
          dayStart: '07:00',
          shifts: [{ name: 'A', start: '07:00', lengthMinutes: 1440 }],
        },
      ],
      timeZone: 'Asia/Karachi',
    };
    // Thu 10 Dec 06:30 is still Wednesday's production day (index 2); 72.5 h after Monday 06:00 is not "day 3"
    const p = resolveDetailPeriod(
      'this_week',
      Date.parse('2026-12-10T06:30:00+05:00'),
      'none',
      undefined,
      c,
    );
    expect(p.inProgressIndex).toBe(2);
    const later = resolveDetailPeriod(
      'this_week',
      Date.parse('2026-12-10T07:30:00+05:00'),
      'none',
      undefined,
      c,
    );
    expect(later.inProgressIndex).toBe(3);
  });

  it('a 25 h today has 25 hourly buckets and the last one in progress', () => {
    const c = {
      rules: [
        DEFAULT_CALENDAR_RULE,
        {
          effectiveFrom: '2026-12-10',
          dayStart: '07:00',
          shifts: [{ name: 'A', start: '07:00', lengthMinutes: 1440 }],
        },
      ],
      timeZone: 'Asia/Karachi',
    };
    const p = resolveDetailPeriod(
      'today',
      Date.parse('2026-12-10T06:30:00+05:00'),
      'none',
      undefined,
      c,
    );
    expect(p.buckets).toHaveLength(25);
    expect(p.inProgressIndex).toBe(24);
  });
});
