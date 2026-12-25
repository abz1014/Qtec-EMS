import {
  ReportModelSchema,
  ReportPreviewRequestSchema,
  hasPermission,
  reportMidnightNote,
  reportRawRange,
  reportUsesProductionDay,
  type HierarchyResponse,
  REPORT_FORMATS,
  REPORT_TEMPLATE_SLUGS,
  REPORT_TEMPLATE_IDS,
  ReportRunRequestSchema,
  type ReportFormat,
  type ReportModel,
  type ReportParams,
  type ReportRunDto,
  type ReportTemplateId,
  type ReportTemplateInfo,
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
import { mockCalendarCut } from './productionCalendar';
import { mockReportRetentionDays } from './security';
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
  const range = reportRawRange(p, now);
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
  // as the API: templates cut on the production day say when their days run from midnight instead
  const note = reportUsesProductionDay(p.template)
    ? reportMidnightNote(p.period, range.from, range.to, mockCalendarCut(), now)
    : null;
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
      ...(note ? { periodNote: note } : {}),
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

/**
 * Mock report files (B5.6b). A run is "done" on the second time its status is asked, so the status line and the poll are seen. Switch `'runfail'` makes the next runs fail; `'csvonly'` lists only CSV (as before the PDF and XLSX
 * renderers). A second user's run is seeded so a viewer's list shows only their own.
 */
const OTHER_USER = 'u-someone-else';
interface MockRun {
  dto: ReportRunDto;
  fail: boolean;
  /** How many times the status was asked while the run was not finished. */
  asked: number;
}
let runSeq = 0;
const runs: MockRun[] = [];

const FILE_TYPE: Record<ReportFormat, string> = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
};

const settle = (r: MockRun, now: number): ReportRunDto => {
  const d = r.dto;
  // The clock is frozen in the fixture e2e specs, so readiness is counted in answers, not in time: the first
  // answer says "queued", the next one says the file is done (or failed).
  if (d.status === 'queued' || d.status === 'running') {
    r.asked += 1;
    if (r.asked >= 2) {
      const at = new Date(now).toISOString();
      r.dto = r.fail
        ? { ...d, status: 'failed', error: 'The report file could not be made.', finishedAt: at }
        : { ...d, status: 'done', startedAt: d.requestedAt, finishedAt: at, fileSize: 18_432 };
    }
  }
  return r.dto;
};

const visible = (r: MockRun, userId: string, role: string) =>
  r.dto.requestedBy === userId || hasPermission(role as never, 'reports.read.all');

const templateInfos = (): ReportTemplateInfo[] =>
  REPORT_TEMPLATE_IDS.map((id) => {
    const t = templateById(id)!;
    return {
      id,
      label: t.title,
      description: t.desc,
      preview: false,
      formats: switchValue() === 'csvonly' ? ['csv'] : [...REPORT_FORMATS].sort(),
      retentionDays: mockReportRetentionDays(),
    };
  });

function runsHandler(
  path: string,
  method: string,
  body: unknown,
  user: ReturnType<typeof mockUser>,
): Response | undefined {
  const now = Date.now();
  seedOtherUsersRun();
  if (path === '/reports/templates' && method === 'GET') return json(templateInfos());
  if (path === '/reports/runs' && method === 'POST') {
    const parsed = ReportRunRequestSchema.safeParse(body);
    if (!parsed.success) return err(400, 'Bad Request', parsed.error.message);
    const { params, format } = parsed.data;
    if (!templateInfos()[0]!.formats.includes(format))
      return err(422, 'Unprocessable Entity', 'This format is not available');
    const slug = REPORT_TEMPLATE_SLUGS[params.template];
    const day = params.from ? params.from.slice(0, 10) : toSiteIso(now).slice(0, 10);
    const dto: ReportRunDto = {
      id: `run-${++runSeq}`,
      siteId: params.siteId ?? 'site',
      template: params.template,
      params,
      format,
      status: 'queued',
      error: null,
      requestedBy: user.id,
      requestedByName: user.displayName ?? user.username,
      requestedAt: new Date(now).toISOString(),
      startedAt: null,
      finishedAt: null,
      fileName: `${slug}-${day}.${format}`,
      fileSize: null,
    };
    runs.unshift({ dto, fail: switchValue() === 'runfail', asked: 0 });
    return json(dto, 202);
  }
  if (path === '/reports/runs' && method === 'GET') {
    const mine = runs.filter((r) => visible(r, user.id, user.role));
    return json(mine.map((r) => settle(r, now)));
  }
  const m = /^\/reports\/runs\/([^/]+)(\/file)?$/.exec(path);
  if (m && method === 'GET') {
    const r = runs.find((x) => x.dto.id === m[1]);
    if (!r || !visible(r, user.id, user.role)) return err(404, 'Not Found', 'Report run not found');
    const d = settle(r, now);
    if (!m[2]) return json(d);
    if (d.status === 'queued' || d.status === 'running')
      return err(409, 'Conflict', 'The report file is not ready yet');
    if (d.status !== 'done') return err(404, 'Not Found', 'Report run not found');
    return new Response(`mock ${d.format} file`, {
      status: 200,
      headers: { 'Content-Type': FILE_TYPE[d.format] },
    });
  }
  return undefined;
}

/** Test switch `localStorage['qtech.mock.reports.other'] = '1'`: another user's finished file, seen only by an engineer or admin. */
export const MOCK_OTHER_RUN_SWITCH = 'qtech.mock.reports.other';
let seeded = false;
function seedOtherUsersRun(): void {
  if (seeded) return;
  try {
    if (localStorage.getItem(MOCK_OTHER_RUN_SWITCH) !== '1') return;
  } catch {
    return;
  }
  seeded = true;
  const at = new Date(Date.now() - 3_600_000).toISOString();
  runs.push({
    fail: false,
    asked: 0,
    dto: {
      id: `run-${++runSeq}`,
      siteId: 'site',
      template: 'energy_usage',
      params: ReportPreviewRequestSchema.parse({
        template: 'energy_usage',
        period: 'last_7d',
      }),
      format: 'pdf',
      status: 'done',
      error: null,
      requestedBy: OTHER_USER,
      requestedByName: 'Someone Else',
      requestedAt: at,
      startedAt: at,
      finishedAt: at,
      fileName: 'energy-usage-2026-11-01.pdf',
      fileSize: 20_000,
    },
  });
}

export const reportsHandler: MockHandler = ({ path, method, body }) => {
  if (path.startsWith('/reports/') && path !== '/reports/preview') {
    const u = mockUser();
    if (path !== '/reports/templates' && !hasPermission(u.role, 'reports.run'))
      return err(403, 'Forbidden', 'Your role cannot run reports');
    return runsHandler(path, method, body, u);
  }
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
