import {
  CALENDAR_STEP_MINUTES,
  PRODUCTION_DAY_MINUTES,
  calendarRuleProblems,
  minutesToTime,
  timeToMinutes,
  type CalendarRule,
  type ShiftDef,
} from '@qtech-ems/contracts';

/** One shift row of the form: a name and a length in hours (typed text). The start follows from the rows above. */
export interface ShiftRow {
  name: string;
  hours: string;
}
export interface RuleForm {
  from: string;
  dayStart: string;
  shifts: ShiftRow[];
}

const fmtHours = (min: number) => String(min / 60);

export function toRuleForm(rule: CalendarRule | null, from = ''): RuleForm {
  const r = rule ?? {
    dayStart: '06:00',
    shifts: [{ name: 'A', start: '06:00', lengthMinutes: 480 }],
  };
  return {
    from,
    dayStart: r.dayStart,
    shifts: r.shifts.map((s) => ({ name: s.name, hours: fmtHours(s.lengthMinutes) })),
  };
}

/** The shifts of a form: starts follow from the day start and the lengths above. NaN length stays NaN. */
export function formShifts(f: RuleForm): ShiftDef[] {
  let at = timeToMinutes(f.dayStart);
  return f.shifts.map((s) => {
    const lengthMinutes = Math.round(Number(s.hours.replace(',', '.')) * 60);
    const start = Number.isFinite(at) ? minutesToTime(at) : '00:00';
    at += Number.isFinite(lengthMinutes) ? lengthMinutes : 0;
    return { name: s.name.trim(), start, lengthMinutes };
  });
}

export interface RuleCheck {
  problems: string[];
  /** Total of the shift lengths in minutes, for the "adds up to" line. */
  totalMinutes: number;
  ok: boolean;
}

/** Problems in plain words; the same rules as the server (the contracts check), plus the date. */
export function checkRuleForm(f: RuleForm, minFrom: string): RuleCheck {
  const shifts = formShifts(f);
  const problems: string[] = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.from)) problems.push('Pick the date the change starts.');
  else if (f.from < minFrom)
    problems.push(`The change must start on ${minFrom} or later, after today's production day.`);
  const bad = shifts.some(
    (s) => !Number.isInteger(s.lengthMinutes) || s.lengthMinutes < CALENDAR_STEP_MINUTES,
  );
  if (bad) problems.push('Every shift needs a length of at least a quarter of an hour.');
  if (shifts.some((s) => s.name === '')) problems.push('Every shift needs a name.');
  if (!bad) problems.push(...calendarRuleProblems(f.dayStart, shifts));
  const totalMinutes = shifts.reduce(
    (a, s) => a + (Number.isFinite(s.lengthMinutes) ? s.lengthMinutes : 0),
    0,
  );
  return { problems: [...new Set(problems)], totalMinutes, ok: problems.length === 0 };
}

export const DAY_MINUTES = PRODUCTION_DAY_MINUTES;

/** "A 06:00-14:00, B 14:00-22:00": a rule's shifts as one line. */
export function shiftsText(shifts: readonly ShiftDef[]): string {
  return shifts
    .map((s) => `${s.name} ${s.start}-${minutesToTime(timeToMinutes(s.start) + s.lengthMinutes)}`)
    .join(', ');
}
