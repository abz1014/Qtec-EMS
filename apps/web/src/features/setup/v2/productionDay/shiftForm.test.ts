import { describe, expect, it } from 'vitest';
import { DEFAULT_CALENDAR_RULE } from '@qtech-ems/contracts';
import { checkRuleForm, formShifts, shiftsText, toRuleForm } from './shiftForm';

const base = { effectiveFrom: null, dayStart: '06:00', shifts: [] as never[] };
const DEFAULT = {
  ...base,
  shifts: [
    { name: 'A', start: '06:00', lengthMinutes: 480 },
    { name: 'B', start: '14:00', lengthMinutes: 480 },
    { name: 'C', start: '22:00', lengthMinutes: 480 },
  ],
};

describe('shift form', () => {
  it('starts each shift where the one above ends, across midnight', () => {
    const f = toRuleForm(DEFAULT, '2026-12-20');
    expect(formShifts(f).map((s) => s.start)).toEqual(['06:00', '14:00', '22:00']);
    const g = {
      ...f,
      dayStart: '07:00',
      shifts: [
        { name: 'Day', hours: '12' },
        { name: 'Night', hours: '12' },
      ],
    };
    expect(formShifts(g)).toEqual([
      { name: 'Day', start: '07:00', lengthMinutes: 720 },
      { name: 'Night', start: '19:00', lengthMinutes: 720 },
    ]);
    expect(checkRuleForm({ ...g, from: '' }, '2026-12-18').ok).toBe(false); // no date yet
    expect(checkRuleForm({ ...g, from: '2026-12-20' }, '2026-12-18')).toMatchObject({
      ok: true,
      totalMinutes: 1440,
    });
  });

  it('says what is wrong in plain words', () => {
    const f = {
      ...toRuleForm(DEFAULT, '2026-12-17'),
      shifts: [
        { name: 'A', hours: '8' },
        { name: 'A', hours: '9' },
      ],
    };
    const c = checkRuleForm(f, '2026-12-18');
    expect(c.ok).toBe(false);
    const text = c.problems.join(' ');
    expect(text).toMatch(/2026-12-18 or later/);
    expect(text).toMatch(/used twice/);
    expect(text).toMatch(/24 hours/);
    expect(
      checkRuleForm({ ...f, shifts: [{ name: 'A', hours: 'x' }] }, '2026-12-18').problems.join(' '),
    ).toMatch(/length/);
  });

  it('accepts only whole-hour day starts and lengths (C6), and prints the shifts', () => {
    const f = { from: '2026-12-20', dayStart: '07:00', shifts: [{ name: 'All', hours: '24' }] };
    expect(checkRuleForm(f, '2026-12-18').ok).toBe(true);
    expect(checkRuleForm({ ...f, dayStart: '06:30' }, '2026-12-18').ok).toBe(false);
    expect(shiftsText(DEFAULT.shifts)).toBe('A 06:00-14:00, B 14:00-22:00, C 22:00-06:00');
  });

  it("refuses at 05:30 an earlier day start from today's date, field by field", () => {
    const f = { from: '2026-12-19', dayStart: '00:00', shifts: [{ name: 'A', hours: '24' }] };
    const ctx = {
      rules: [DEFAULT_CALENDAR_RULE],
      timeZone: 'Asia/Karachi',
      now: Date.parse('2026-12-19T00:30:00Z'),
    };
    const c = checkRuleForm(f, '2026-12-19', ctx);
    expect(c.ok).toBe(false);
    expect(c.from).toMatch(/already run/);
    expect(checkRuleForm({ ...f, from: '2026-12-20' }, '2026-12-19', ctx).ok).toBe(true);
    expect(checkRuleForm({ ...f, from: '2026-02-30' }, '2026-12-19', ctx).from).toMatch(
      /real date/,
    );
    expect(
      checkRuleForm({ ...f, shifts: [{ name: '', hours: '24' }] }, '2026-12-19').shifts[0],
    ).toMatch(/name/);
  });

  it('checks a delete-like move from the old date, and lets a rename through', () => {
    const rule = (from: string | null, dayStart: string) => ({
      effectiveFrom: from,
      dayStart,
      shifts: [{ name: 'A', start: dayStart, lengthMinutes: 1440 }],
    });
    const rules = [DEFAULT_CALENDAR_RULE, rule('2026-12-20', '23:00')];
    const ctx = {
      rules,
      oldFrom: '2026-12-20',
      timeZone: 'Asia/Karachi',
      now: Date.parse('2026-12-20T02:00:00Z'),
    };
    const moved = { from: '2026-12-22', dayStart: '23:00', shifts: [{ name: 'A', hours: '24' }] };
    expect(checkRuleForm(moved, '2026-12-20', ctx).from).toMatch(/already run/);
    const same = { ...moved, from: '2026-12-20', shifts: [{ name: 'Night', hours: '24' }] };
    expect(checkRuleForm(same, '2026-12-20', ctx).ok).toBe(true);
  });
});
