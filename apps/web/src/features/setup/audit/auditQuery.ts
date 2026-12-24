import {
  AUDIT_ACTION_GROUPS,
  addLabelDays,
  productionDayByLabel,
  resolvePeriod,
  type PeriodCut,
  siteParts,
  siteMidnight,
  startOfSiteDay,
  startOfSiteMonth,
  startOfSiteWeek,
  toSiteIso,
} from '@qtech-ems/contracts';

const DAY = 86_400_000;

/** Period presets of the viewer. Weeks start on Monday; every boundary is Pakistan time. */
export const AUDIT_PRESETS = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'last_7d', label: 'Last 7 days' },
  { id: 'this_week', label: 'This week (Mon-Sun)' },
  { id: 'last_week', label: 'Last week (Mon-Sun)' },
  { id: 'this_month', label: 'This month' },
  { id: 'last_month', label: 'Last month' },
  { id: 'all', label: 'All time' },
  { id: 'custom', label: 'Custom dates' },
] as const;
export type AuditPresetId = (typeof AUDIT_PRESETS)[number]['id'];

export interface AuditFilters {
  preset: AuditPresetId;
  /** Custom range, site-local calendar dates `YYYY-MM-DD` (to is inclusive). */
  fromDate: string;
  toDate: string;
  /** Action group id, or '' for all. */
  group: string;
  /** One action inside the group, or '' for the whole group. */
  action: string;
  actor: string;
  targetType: string;
  targetId: string;
  /** Text search over the loaded rows (the API has no free-text filter). */
  text: string;
}

export const EMPTY_AUDIT_FILTERS: AuditFilters = {
  preset: 'last_7d',
  fromDate: '',
  toDate: '',
  group: '',
  action: '',
  actor: '',
  targetType: '',
  targetId: '',
  text: '',
};

/** [from, to) of a preset as epoch ms (null = open end); `to` is exclusive. */
export function auditRange(
  f: Pick<AuditFilters, 'preset' | 'fromDate' | 'toDate'>,
  now: number,
  cut?: PeriodCut,
): { from: number | null; to: number | null } {
  const today = startOfSiteDay(now);
  // today, yesterday, this and last week, this and last month are cut on the production day of the site (F-1b)
  if (cut) {
    const id = {
      today: 'today',
      yesterday: 'yesterday',
      this_week: 'this_week',
      last_week: 'this_week',
      this_month: 'this_month',
      last_month: 'last_month',
      last_7d: 'last_7d',
    }[f.preset as string] as
      'today' | 'yesterday' | 'this_week' | 'this_month' | 'last_month' | 'last_7d' | undefined;
    if (id) {
      const r = resolvePeriod(id, now, 'previous', cut);
      const w = f.preset === 'last_week' ? r.previous! : r.current;
      return { from: w.from, to: w.to };
    }
    // a custom range runs from day start to day start (owner answer C3)
    if (f.preset === 'custom') {
      const start = (date: string, add: number): number | null =>
        /^\d{4}-\d{2}-\d{2}$/.test(date)
          ? productionDayByLabel(cut.rules, cut.timeZone, addLabelDays(date, add)).start
          : null;
      return { from: start(f.fromDate, 0), to: start(f.toDate, 1) };
    }
  }
  switch (f.preset) {
    case 'today':
      return { from: today, to: today + DAY };
    case 'yesterday':
      return { from: today - DAY, to: today };
    case 'last_7d':
      return { from: today - 6 * DAY, to: today + DAY };
    case 'this_week': {
      const w = startOfSiteWeek(now);
      return { from: w, to: w + 7 * DAY };
    }
    case 'last_week': {
      const w = startOfSiteWeek(now);
      return { from: w - 7 * DAY, to: w };
    }
    case 'this_month': {
      const m = siteParts(now);
      return { from: startOfSiteMonth(now), to: siteMidnight(m.y, m.m + 1, 1) };
    }
    case 'last_month': {
      const m = siteParts(now);
      return { from: siteMidnight(m.y, m.m - 1, 1), to: startOfSiteMonth(now) };
    }
    case 'custom': {
      const parse = (s: string): number | null => {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
        return m ? siteMidnight(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
      };
      const from = parse(f.fromDate);
      const to = parse(f.toDate);
      return { from, to: to === null ? null : to + DAY };
    }
    default:
      return { from: null, to: null };
  }
}

/** Actions of the chosen group / action, [] when no action filter applies. */
export function auditActions(f: Pick<AuditFilters, 'group' | 'action'>): string[] {
  if (f.action) return [f.action];
  const g = AUDIT_ACTION_GROUPS.find((x) => x.id === f.group);
  return g ? [...g.actions] : [];
}

export type AuditQueryParams = Record<string, string | string[]>;

/** Filters to GET /audit (and /audit/export) query parameters. */
export function buildAuditQuery(f: AuditFilters, now: number, cut?: PeriodCut): AuditQueryParams {
  const q: AuditQueryParams = {};
  const { from, to } = auditRange(f, now, cut);
  if (from !== null) q.from = toSiteIso(from);
  if (to !== null) q.to = toSiteIso(to);
  const actions = auditActions(f);
  if (actions.length) q.action = actions;
  if (f.actor.trim()) q.actor = f.actor.trim();
  if (f.targetType.trim()) q.targetType = f.targetType.trim();
  if (f.targetId.trim()) q.targetId = f.targetId.trim();
  return q;
}

/** Problem with a custom range (end before start), or null. Other presets are always valid. */
export function auditRangeError(
  f: Pick<AuditFilters, 'preset' | 'fromDate' | 'toDate'>,
): string | null {
  if (f.preset !== 'custom') return null;
  const { from, to } = auditRange(f, 0);
  return from !== null && to !== null && from >= to
    ? 'The end date must not be before the start date.'
    : null;
}
