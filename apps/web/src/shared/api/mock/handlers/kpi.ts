import {
  hasPermission,
  KpiDenominatorsPutSchema,
  toSiteIso,
  type KpiDenominator,
} from '@qtech-ems/contracts';
import { mockUser } from './auth';
import { json, type MockHandler } from './types';

/**
 * Mock `/kpi-denominators` (B5.7a). Entries persist in localStorage `qtech.mock.kpi`, so a page reload keeps them.
 * Mirrors the API: `data.read` reads, `settings.write` saves, a value of 0 or less or a non-ASCII id is a 400, the
 * same (id, period) overwrites, a remove-only save works. There are no built-in names: the list starts empty.
 */
const STORE_KEY = 'qtech.mock.kpi';
const SITE = 'site1';

let memory: KpiDenominator[] = [];

function load(): KpiDenominator[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? (JSON.parse(raw) as KpiDenominator[]) : [];
  } catch {
    return memory;
  }
}
function save(list: KpiDenominator[]): void {
  memory = list;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(list));
  } catch {
    /* memory only */
  }
}

/** Test hook: back to no entries. */
export function resetMockKpi(): void {
  memory = [];
  try {
    localStorage.removeItem(STORE_KEY);
  } catch {
    /* ignore */
  }
}

const err = (status: number, error: string, message: string) =>
  json({ statusCode: status, error, message }, status);

const instant = (iso: string) => Date.parse(iso);
const sameKey = (a: { id: string; periodStart: string }, b: { id: string; periodStart: string }) =>
  a.id === b.id && instant(a.periodStart) === instant(b.periodStart);

export const kpiHandler: MockHandler = ({ path, method, body, url }) => {
  if (path !== '/kpi-denominators') return undefined;
  const user = mockUser();
  if (method === 'GET') {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const list = load()
      .filter((e) => (from ? instant(e.periodStart) >= instant(from) : true))
      .filter((e) => (to ? instant(e.periodStart) < instant(to) : true))
      .sort((a, b) => a.id.localeCompare(b.id) || instant(a.periodStart) - instant(b.periodStart));
    return json({ entries: list });
  }
  if (method === 'PUT') {
    if (!hasPermission(user.role, 'settings.write'))
      return err(403, 'Forbidden', 'Your role cannot change KPI inputs');
    const parsed = KpiDenominatorsPutSchema.safeParse(body ?? {});
    if (!parsed.success) {
      const i = parsed.error.issues[0]!;
      return err(
        400,
        'Bad Request',
        `body${i.path.length ? '.' + i.path.join('.') : ''}: ${i.message}`,
      );
    }
    let list = load();
    const { entries, remove = [] } = parsed.data;
    const changed = [...remove, ...entries].some((w) => {
      if (w.was === undefined) return false;
      const now = list.find((e) => sameKey(e, w));
      if (w.was === null) return now !== undefined;
      return (
        !now || now.name !== w.was.name || now.unit !== w.was.unit || now.value !== w.was.value
      );
    });
    if (changed)
      return err(
        409,
        'Conflict',
        'Someone changed or removed this entry after you opened this window. Nothing was saved. Close it and look again.',
      );
    for (const r of remove) list = list.filter((e) => !sameKey(e, r));
    const now = new Date().toISOString();
    for (const e of entries) {
      // one period type per id (the API refuses the same way)
      const other = list.find(
        (x) =>
          x.id === e.id &&
          x.periodGrain !== e.periodGrain &&
          instant(x.periodStart) !== instant(e.periodStart),
      );
      if (other)
        return err(
          400,
          'Bad Request',
          `${other.name} is entered per ${other.periodGrain}; it cannot also have a ${e.periodGrain} entry.`,
        );
      const fields = { ...e };
      delete fields.was;
      const stored: KpiDenominator = {
        ...fields,
        periodStart: toSiteIso(instant(e.periodStart)),
        siteId: SITE,
        enteredBy: user.displayName ?? user.username,
        enteredAt: now,
      };
      list = list.filter((x) => !sameKey(x, stored));
      list.push(stored);
    }
    save(list);
    return json({ entries: list });
  }
  return undefined;
};
