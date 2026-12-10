import {
  ReportModelSchema,
  ReportPreviewRequestSchema,
  hasPermission,
  resolvePeriod,
  type HierarchyResponse,
  type ReportModel,
  type ReportParams,
  type ReportTemplateId,
} from '@qtech-ems/contracts';
import { toSiteIso } from '@/features/energy/model';
import { rangeText } from '@/features/reports/v2/periods';
import { sampleView } from '@/features/reports/v2/sample';
import { templateById } from '@/features/reports/v2/templates';
import { rollupText } from '@/features/reports/v2/view';
import { isFixtureMode } from '../fixtureMode';
import { fixtureHierarchy } from '../fixtures/mockup/handlers/hierarchy';
import { mockUser } from './auth';
import { mockHierarchy } from './hierarchy';
import { json, type MockHandler } from './types';

/**
 * Mock of the report engine (B5.4e): `POST /reports/preview` builds the model of templates 2 to 6 from the
 * fixed sample bodies of `sample.ts`, so what the fixture shows is unchanged. The answer has the real
 * `ReportModel` shape, so the page, Save and a reopened run behave exactly as against the API.
 *
 * Test switch: `localStorage['qtech.mock.reports'] = 'busy'` answers 429 (a preview is already running,
 * one per user), `'big'` answers 422 (too large), `'down'` answers 503.
 */
export const MOCK_REPORTS_SWITCH = 'qtech.mock.reports';

const PREVIEW_USER_BUSY_TEXT =
  'You already have a preview running. Wait for it to finish, then try again.';
const PREVIEW_TOO_LARGE_TEXT =
  'This report is too large to preview. Shorten the period or choose fewer sources.';

const err = (status: number, error: string, message: string) =>
  json({ statusCode: status, error, message }, status);

const switchValue = (): string | null => {
  try {
    return localStorage.getItem(MOCK_REPORTS_SWITCH);
  } catch {
    return null;
  }
};

/** The mock report model of the (already validated) params at `now`. */
export function mockReportModel(
  p: ReportParams,
  hier: HierarchyResponse,
  now: number,
  generatedBy: string,
): ReportModel {
  const tpl = templateById(p.template)!;
  const range =
    p.period === 'custom'
      ? { from: Date.parse(p.from!), to: Date.parse(p.to!) }
      : resolvePeriod(p.period, now).current;
  const byId = new Map(hier.nodes.map((n) => [n.id, n.name]));
  const meters = hier.nodes.filter((n) => n.kind === 'meter' && !n.isTotal).map((n) => n.name);
  const view = sampleView({
    template: p.template as Exclude<ReportTemplateId, 'energy_usage'>,
    from: range.from,
    to: range.to,
    grain: p.rollup,
    meters,
    now,
  });
  const model: ReportModel = {
    title: tpl.title,
    subtitle: tpl.desc,
    generatedAt: toSiteIso(now),
    generatedBy,
    meta: {
      siteName: hier.nodes.find((n) => n.kind === 'site')?.name ?? '',
      sourcesText:
        p.sources.length === 0
          ? 'Site total'
          : p.sources.map((s) => byId.get(s.id) ?? s.id).join(', '),
      periodText: `${rangeText(range.from, range.to)} (Pakistan Time)`,
      rollupText: rollupText(p.rollup),
    },
    kpis: view.kpis.map((k) => ({ label: k.l, value: k.v, unit: k.u, note: k.n ?? null })),
    chart: view.chart,
    table: {
      headers: view.headers,
      rows: view.rows,
      ...(view.totalRow ? { totalRow: view.totalRow } : {}),
      ...(view.shareCol !== undefined ? { shareCol: view.shareCol } : {}),
    },
    subTables: view.sub ? [view.sub] : [],
    notes: view.notes,
  };
  return ReportModelSchema.parse(model);
}

export const reportsHandler: MockHandler = ({ path, method, body }) => {
  if (path !== '/reports/preview' || method !== 'POST') return undefined;
  const user = mockUser();
  if (!hasPermission(user.role, 'reports.run'))
    return err(403, 'Forbidden', 'Your role cannot run reports');
  const sw = switchValue();
  if (sw === 'busy') {
    // Like the API: a 429 says when to try again (2 s here, so a test waits briefly).
    const res = err(429, 'Too Many Requests', PREVIEW_USER_BUSY_TEXT);
    res.headers.set('Retry-After', '2');
    return res;
  }
  if (sw === 'big') return err(422, 'Unprocessable Entity', PREVIEW_TOO_LARGE_TEXT);
  if (sw === 'down') return err(503, 'Service Unavailable', 'The report service is not available');
  const parsed = ReportPreviewRequestSchema.safeParse(body);
  if (!parsed.success) return err(400, 'Bad Request', parsed.error.message);
  if (parsed.data.template === 'energy_usage')
    return err(422, 'Unprocessable Entity', 'Energy Usage is built on the page');
  const hier = isFixtureMode() ? fixtureHierarchy() : mockHierarchy();
  return json(mockReportModel(parsed.data, hier, Date.now(), user.displayName ?? user.username));
};
