import {
  CalendarRuleInputSchema,
  DEFAULT_CALENDAR_RULE,
  SITE_TIMEZONE,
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

/** Test hook: back to the default rule only. */
export function resetMockProductionCalendar(): void {
  rules = [BASE];
  seq = 0;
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
    editable: true,
  };
}

/** GET/POST/PUT/DELETE /settings/site/:id/production-calendar (F-1) for the demo site; kept for the session. */
export const productionCalendarHandler: MockHandler = ({ path, method, body }) => {
  const m = /^\/settings\/site\/[^/]+\/production-calendar(?:\/([^/]+))?$/.exec(path);
  if (!m) return undefined;
  const id = m[1];
  const now = Date.now();
  if (method === 'GET' && !id) return json(view(now));
  if (method === 'DELETE' && id) {
    const r = rules.find((x) => x.id === id);
    if (!r) return notFound('rule not found');
    if (r.effectiveFrom === null || r.effectiveFrom <= view(now).today.label)
      return bad('This rule cannot be deleted', 409);
    rules = rules.filter((x) => x.id !== id);
    return new Response(null, { status: 204 });
  }
  if (method === 'POST' || method === 'PUT') {
    const parsed = CalendarRuleInputSchema.safeParse(body);
    if (!parsed.success) return bad(parsed.error.issues.map((i) => i.message).join('; '));
    if (parsed.data.effectiveFrom <= view(now).today.label)
      return bad("effectiveFrom: a change can only start after today's production day");
    if (rules.some((r) => r.effectiveFrom === parsed.data.effectiveFrom && r.id !== id))
      return bad('Another rule of this site already starts on that date.', 409);
    if (method === 'POST') {
      rules = [...rules, { id: `mock-${++seq}`, ...parsed.data }];
    } else {
      const r = rules.find((x) => x.id === id);
      if (!r) return notFound('rule not found');
      if (r.effectiveFrom === null || r.effectiveFrom <= view(now).today.label)
        return bad('This rule is read-only', 409);
      rules = rules.map((x) => (x.id === id ? { id: x.id, ...parsed.data } : x));
    }
    const out = view(now).rules.find((r) => r.effectiveFrom === parsed.data.effectiveFrom)!;
    return json(out, method === 'POST' ? 201 : 200);
  }
  return undefined;
};
