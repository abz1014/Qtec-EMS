import { describe, expect, it } from 'vitest';
import { DEFAULT_CALENDAR_RULE } from '@qtech-ems/contracts';
import {
  AUDIT_PRESETS,
  EMPTY_AUDIT_FILTERS,
  auditRange,
  auditRangeError,
  buildAuditQuery,
} from './auditQuery';

// Fri 04 Dec 2026 21:16 PKT.
const NOW = Date.parse('2026-12-04T16:16:00Z');
const f = (o: Partial<typeof EMPTY_AUDIT_FILTERS>) => ({ ...EMPTY_AUDIT_FILTERS, ...o });

describe('audit period presets (PKT, weeks start Monday)', () => {
  it('this week runs Monday to the next Monday', () => {
    expect(buildAuditQuery(f({ preset: 'this_week' }), NOW)).toMatchObject({
      from: '2026-11-30T00:00:00+05:00',
      to: '2026-12-07T00:00:00+05:00',
    });
  });
  it('last week is the Monday-based week before', () => {
    expect(buildAuditQuery(f({ preset: 'last_week' }), NOW)).toMatchObject({
      from: '2026-11-23T00:00:00+05:00',
      to: '2026-11-30T00:00:00+05:00',
    });
  });
  it('on a Sunday the week still began on the Monday before', () => {
    const sunday = Date.parse('2026-12-06T10:00:00Z');
    expect(auditRange({ preset: 'this_week', fromDate: '', toDate: '' }, sunday).from).toBe(
      Date.parse('2026-11-29T19:00:00Z'),
    );
  });
  it('today and yesterday use PKT midnight, also late evening UTC', () => {
    const late = Date.parse('2026-12-04T20:00:00Z'); // 01:00 on the 5th in PKT
    expect(buildAuditQuery(f({ preset: 'today' }), late).from).toBe('2026-12-05T00:00:00+05:00');
    expect(buildAuditQuery(f({ preset: 'yesterday' }), late)).toMatchObject({
      from: '2026-12-04T00:00:00+05:00',
      to: '2026-12-05T00:00:00+05:00',
    });
  });
  it('months and all time', () => {
    expect(buildAuditQuery(f({ preset: 'last_month' }), NOW)).toMatchObject({
      from: '2026-11-01T00:00:00+05:00',
      to: '2026-12-01T00:00:00+05:00',
    });
    expect(buildAuditQuery(f({ preset: 'this_month' }), NOW).to).toBe('2027-01-01T00:00:00+05:00');
    expect(buildAuditQuery(f({ preset: 'all' }), NOW)).toEqual({});
  });
  it('custom dates: the end date is inclusive', () => {
    expect(
      buildAuditQuery(f({ preset: 'custom', fromDate: '2026-12-01', toDate: '2026-12-02' }), NOW),
    ).toMatchObject({ from: '2026-12-01T00:00:00+05:00', to: '2026-12-03T00:00:00+05:00' });
  });
});

describe('audit filters to query parameters', () => {
  it('maps group, action, actor and target; text is not sent', () => {
    const q = buildAuditQuery(
      f({
        preset: 'all',
        group: 'users',
        actor: ' admin ',
        targetType: 'user',
        targetId: 'u-1',
        text: 'x',
      }),
      NOW,
    );
    expect(q.action).toEqual([
      'user_create',
      'user_update',
      'user_password_reset',
      'user_sessions_revoke',
    ]);
    expect(q).toMatchObject({ actor: 'admin', targetType: 'user', targetId: 'u-1' });
    expect(q).not.toHaveProperty('text');
  });
  it('one action wins over its group', () => {
    expect(
      buildAuditQuery(f({ preset: 'all', group: 'users', action: 'user_create' }), NOW).action,
    ).toEqual(['user_create']);
  });
});

describe('custom range check', () => {
  it('flags an end date before the start date only', () => {
    expect(
      auditRangeError(f({ preset: 'custom', fromDate: '2026-12-05', toDate: '2026-12-01' })),
    ).toMatch(/end date/);
    expect(
      auditRangeError(f({ preset: 'custom', fromDate: '2026-12-01', toDate: '2026-12-01' })),
    ).toBeNull();
    expect(auditRangeError(f({ preset: 'this_week' }))).toBeNull();
  });
});

describe('audit presets on the production day (F-1b)', () => {
  const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
  it('today, this week and this month start at 06:00 with the calendar', () => {
    expect(buildAuditQuery(f({ preset: 'today' }), NOW, cut)).toMatchObject({
      from: '2026-12-04T06:00:00+05:00',
      to: '2026-12-05T06:00:00+05:00',
    });
    expect(buildAuditQuery(f({ preset: 'this_week' }), NOW, cut)).toMatchObject({
      from: '2026-11-30T06:00:00+05:00',
      to: '2026-12-07T06:00:00+05:00',
    });
    expect(buildAuditQuery(f({ preset: 'last_week' }), NOW, cut)).toMatchObject({
      from: '2026-11-23T06:00:00+05:00',
      to: '2026-11-30T06:00:00+05:00',
    });
    expect(buildAuditQuery(f({ preset: 'this_month' }), NOW, cut)).toMatchObject({
      from: '2026-12-01T06:00:00+05:00',
      to: '2027-01-01T06:00:00+05:00',
    });
    expect(buildAuditQuery(f({ preset: 'last_month' }), NOW, cut)).toMatchObject({
      from: '2026-11-01T06:00:00+05:00',
      to: '2026-12-01T06:00:00+05:00',
    });
  });
  it('at 03:00 today is the production day that began yesterday', () => {
    const early = Date.parse('2026-12-03T22:00:00Z'); // 03:00 PKT on 4 Dec
    expect(buildAuditQuery(f({ preset: 'today' }), early, cut)).toMatchObject({
      from: '2026-12-03T06:00:00+05:00',
      to: '2026-12-04T06:00:00+05:00',
    });
  });
  it('last 7 days and a custom range start at the day start (C3); "all" is untouched', () => {
    expect(auditRange(f({ preset: 'all' }), NOW, cut)).toEqual(
      auditRange(f({ preset: 'all' }), NOW),
    );
    const week = buildAuditQuery(f({ preset: 'last_7d' }), NOW, cut);
    expect(week.from).toContain('T06:00:00+05:00');
    const custom = f({ preset: 'custom', fromDate: '2026-12-01', toDate: '2026-12-02' });
    expect(buildAuditQuery(custom, NOW, cut)).toMatchObject({
      from: '2026-12-01T06:00:00+05:00',
      to: '2026-12-03T06:00:00+05:00',
    });
  });
});

describe('the week presets', () => {
  it('are named without week days, since the week start is a site setting', () => {
    const label = (id: string) => AUDIT_PRESETS.find((p) => p.id === id)!.label;
    expect(label('this_week')).toBe('This week');
    expect(label('last_week')).toBe('Last week');
  });
});
