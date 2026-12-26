import {
  CalendarRuleInputSchema,
  type CalendarRuleInput,
  calendarEditProblem,
  calendarDateProblem,
  DEFAULT_CALENDAR_RULE,
  DEFAULT_WEEK_START_DAY,
  SITE_TIMEZONE,
  WeekStartUpdateSchema,
  productionDayAt,
  shiftAt,
  type CalendarRule,
  type CalendarRuleRecord,
  type ProductionCalendarResponse,
} from '@qtech-ems/contracts';
import { json, notFound, type MockHandler } from './types';

interface Stored extends CalendarRule {
  id: string;
}
const BASE: Stored = { id: 'mock-base', ...DEFAULT_CALENDAR_RULE };
let rules: Stored[] = [BASE];
let seq = 0;
let weekStartDay = DEFAULT_WEEK_START_DAY;

/** The rules and zone the mock site is cut with (the average's production days). */
export const mockCalendarCut = () => ({ rules: rules as CalendarRule[], timeZone: SITE_TIMEZONE });

const sameRule = (r: Stored, was: NonNullable<CalendarRuleInput['was']>) =>
  r.effectiveFrom === was.effectiveFrom &&
  r.dayStart === was.dayStart &&
  JSON.stringify(r.shifts) === JSON.stringify(was.shifts);

/** Test hook: back to the default rule only. */
export function resetMockProductionCalendar(): void {
  rules = [BASE];
  seq = 0;
  weekStartDay = DEFAULT_WEEK_START_DAY;
}

const bad = (message: string, status = 400) =>
  json({ statusCode: status, error: status === 409 ? 'Conflict' : 'Bad Request', message }, status);

function view(now: number): ProductionCalendarResponse {
  const day = productionDayAt(rules, SITE_TIMEZONE, now);
  const current = rules.reduce(
    (k, r, i) => (r.effectiveFrom !== null && r.effectiveFrom <= day.label ? i : k),
    0,
  );
  const at = new Date(0).toISOString();
  return {
    siteId: 'site1',
    timeZone: SITE_TIMEZONE,
    rules: rules.map((r, i): CalendarRuleRecord => ({
      ...r,
      state: i < current ? 'past' : i === current ? 'current' : 'future',
      createdAt: at,
      createdBy: null,
      updatedAt: at,
      updatedBy: null,
    })),
    today: {
      label: day.label,
      start: new Date(day.start).toISOString(),
      end: new Date(day.end).toISOString(),
      dayStart: day.dayStart,
      shift: shiftAt(rules, SITE_TIMEZONE, now).shift.name,
    },
    weekStartDay,
    editable: true,
  };
}

const READ_ONLY_FIRST =
  'The first rule applies from the beginning and cannot be changed or deleted';
const READ_ONLY_STARTED = 'This rule has already started, so it is read-only';

/**
 * GET/POST/PUT/DELETE /settings/site/:id/production-calendar (F-1) for the demo site; kept for the session. Same
 * checks, order and messages as the API. A change: 400 for the shape, 400 for the date, then for a PUT or DELETE 404
 * and 409 (first or started rule), then 400 for the time check (`calendarEditProblem`), then 409 for a start date
 * that is taken.
 */
export const productionCalendarHandler: MockHandler = ({ path, method, body }) => {
  if (method === 'PUT' && /^\/settings\/site\/[^/]+\/week-start$/.test(path)) {
    const p = WeekStartUpdateSchema.safeParse(body);
    if (!p.success) return bad('weekStartDay must be a whole number from 1 (Monday) to 7 (Sunday)');
    weekStartDay = p.data.weekStartDay;
    return json({ weekStartDay });
  }
  const m = /^\/settings\/site\/[^/]+\/production-calendar(?:\/([^/]+))?$/.exec(path);
  if (!m) return undefined;
  const id = m[1];
  const now = Date.now();
  if (method === 'GET' && !id) return json(view(now));
  const todayLabel = () => view(now).today.label;
  const mutable = (r: Stored | undefined) => {
    if (!r) return notFound(`production calendar rule "${id}" not found`);
    if (r.effectiveFrom === null) return bad(READ_ONLY_FIRST, 409);
    if (r.effectiveFrom <= todayLabel()) return bad(READ_ONLY_STARTED, 409);
    return null;
  };
  if (method === 'DELETE' && id) {
    const r = rules.find((x) => x.id === id);
    const refused = mutable(r);
    if (refused) return refused;
    const problem = calendarEditProblem(rules, { oldFrom: r!.effectiveFrom }, SITE_TIMEZONE, now);
    if (problem) return bad(problem);
    const was = (body as { was?: CalendarRuleInput['was'] } | undefined)?.was;
    if (was && !sameRule(r!, was))
      return bad(
        'Someone changed this rule after you opened this page. Nothing was deleted. Check it and try again.',
        409,
      );
    rules = rules.filter((x) => x.id !== id);
    return new Response(null, { status: 204 });
  }
  if (method === 'POST' || method === 'PUT') {
    if (method === 'PUT' && !id) return undefined;
    const parsed = CalendarRuleInputSchema.safeParse(body);
    if (!parsed.success) {
      return bad(
        parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
      );
    }
    const input = parsed.data;
    const dateProblem = calendarDateProblem(input.effectiveFrom);
    if (dateProblem) return bad(dateProblem);
    const old = method === 'PUT' ? rules.find((x) => x.id === id) : undefined;
    if (method === 'PUT') {
      const refused = mutable(old);
      if (refused) return refused;
    }
    const problem = calendarEditProblem(
      rules,
      {
        oldFrom: old?.effectiveFrom,
        next: {
          effectiveFrom: input.effectiveFrom,
          dayStart: input.dayStart,
          shifts: input.shifts,
        },
      },
      SITE_TIMEZONE,
      now,
    );
    if (problem) return bad(problem);
    const was = input.was;
    if (old && was && !sameRule(old, was))
      return bad(
        'Someone changed this rule after you opened this window. Nothing was saved. Close it and look again.',
        409,
      );
    if (rules.some((r) => r.id !== id && r.effectiveFrom === input.effectiveFrom))
      return bad('Another rule of this site already starts on that date.', 409);
    const changed =
      method === 'POST'
        ? [
            ...rules,
            {
              id: `mock-${++seq}`,
              effectiveFrom: input.effectiveFrom,
              dayStart: input.dayStart,
              shifts: input.shifts,
            },
          ]
        : rules.map((x) =>
            x.id === id
              ? {
                  id: x.id,
                  effectiveFrom: input.effectiveFrom,
                  dayStart: input.dayStart,
                  shifts: input.shifts,
                }
              : x,
          );
    // oldest first with the base rule (no date) on top, as the API lists them
    rules = changed.sort((a, b) => (a.effectiveFrom ?? '').localeCompare(b.effectiveFrom ?? ''));
    const out = view(now).rules.find((r) => r.effectiveFrom === input.effectiveFrom)!;
    return json(out, method === 'POST' ? 201 : 200);
  }
  return undefined;
};
