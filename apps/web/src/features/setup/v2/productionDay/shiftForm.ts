import {
  CALENDAR_STEP_MINUTES,
  PRODUCTION_DAY_MINUTES,
  calendarEditProblem,
  calendarDateProblem,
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

/** The calendar a change is checked against: the rules without the one being changed, the zone and "now". */
export interface ChangeContext {
  /** The whole stored calendar. */
  rules: readonly CalendarRule[];
  /** Start date of the rule being edited (undefined when adding). */
  oldFrom?: string | null;
  timeZone: string;
  now: number;
}

export interface RuleCheck {
  /** Problem per field, in plain words; undefined when the field is fine. */
  from?: string;
  dayStart?: string;
  shifts: (string | undefined)[];
  /** Problems with the shifts as a whole (they must tile the 24 h). */
  general: string[];
  /** All problems in one list. */
  problems: string[];
  /** Total of the shift lengths in minutes, for the "adds up to" line. */
  totalMinutes: number;
  ok: boolean;
}

const stripPath = (m: string) => m.replace(/^effectiveFrom: /, '');

/**
 * Problems in plain words; the same rules as the server (the contracts checks), including the date and the rule that
 * a change must not move time that has already run. `minFrom` is the earliest date; `ctx` adds the time check.
 */
export function checkRuleForm(f: RuleForm, minFrom: string, ctx?: ChangeContext): RuleCheck {
  const shifts = formShifts(f);
  const rowErrors = shifts.map((s) =>
    s.name === ''
      ? 'Give the shift a name.'
      : !Number.isInteger(s.lengthMinutes) || s.lengthMinutes < CALENDAR_STEP_MINUTES
        ? 'Needs a length of at least one hour.'
        : undefined,
  );
  const rowsOk = rowErrors.every((e) => e === undefined);
  let dayStart: string | undefined;
  const general: string[] = [];
  if (rowsOk) {
    for (const p of calendarRuleProblems(f.dayStart, shifts)) {
      if (/day start/i.test(p)) dayStart = p;
      else general.push(p);
    }
    // a part-hour day start moves every shift off the hour: that is one mistake, so the shifts are checked as if
    // the day started on the hour
    const start = timeToMinutes(f.dayStart);
    if (dayStart && Number.isFinite(start) && start % CALENDAR_STEP_MINUTES !== 0) {
      const whole = minutesToTime(start - (start % CALENDAR_STEP_MINUTES));
      general.length = 0;
      general.push(
        ...calendarRuleProblems(whole, formShifts({ ...f, dayStart: whole })).filter(
          (p) => !/day start/i.test(p),
        ),
      );
    }
  }
  let from: string | undefined;
  const dateProblem = calendarDateProblem(f.from);
  if (!f.from) from = 'Pick the date the change starts.';
  else if (dateProblem) from = stripPath(dateProblem);
  else if (f.from < minFrom) {
    from = `The change must start on ${minFrom} or later, after today's production day.`;
  } else if (ctx && rowsOk && !dayStart && general.length === 0) {
    const p = calendarEditProblem(
      ctx.rules,
      { oldFrom: ctx.oldFrom, next: { effectiveFrom: f.from, dayStart: f.dayStart, shifts } },
      ctx.timeZone,
      ctx.now,
    );
    if (p) from = stripPath(p);
  }
  const problems = [
    ...(from ? [from] : []),
    ...(dayStart ? [dayStart] : []),
    ...rowErrors.flatMap((e, i) => (e ? [`Shift ${i + 1}: ${e}`] : [])),
    ...general,
  ];
  const totalMinutes = shifts.reduce(
    (a, s) => a + (Number.isFinite(s.lengthMinutes) ? s.lengthMinutes : 0),
    0,
  );
  return {
    from,
    dayStart,
    shifts: rowErrors,
    general,
    problems,
    totalMinutes,
    ok: problems.length === 0,
  };
}

export const DAY_MINUTES = PRODUCTION_DAY_MINUTES;

/** "A 06:00-14:00, B 14:00-22:00": a rule's shifts as one line. */
export function shiftsText(shifts: readonly ShiftDef[]): string {
  return shifts
    .map((s) => `${s.name} ${s.start}-${minutesToTime(timeToMinutes(s.start) + s.lengthMinutes)}`)
    .join(', ');
}
