import {
  ALARM_VIEW_SCHEMA_VERSION,
  AlarmViewDocSchema,
  CreateLibraryItemRequestSchema,
  DASHBOARD_SCHEMA_VERSION,
  DashboardDocSchema,
  EnergyUsageReportDocSchema,
  REPORT_SCHEMA_VERSION,
  TREND_SCHEMA_VERSION,
  TrendDocSchema,
  RenameLibraryItemRequestSchema,
  hasPermission,
  type LibraryItem,
  type LibraryItemSummary,
  type LibraryKind,
} from '@qtech-ems/contracts';
import type { z } from 'zod';
import { isFixtureMode } from '../fixtureMode';
import { mockUser } from './auth';
import { json, notFound, type MockHandler } from './types';

/**
 * The 12 system dashboards (SD1), a generated copy of `apps/api/src/library/system/dashboards` (written by
 * `tools/redesign/extract-dashboards.mjs`, drift-checked). Ids are `sys-<folder>-<item>`, folder names as the API lists them.
 */
const SYSTEM_FILES = import.meta.glob('../fixtures/system-dashboards/*.json', {
  eager: true,
  import: 'default',
}) as Record<string, unknown>;
interface SystemManifest {
  folders: { id: string; name: string; items: { id: string; name: string; file: string }[] }[];
}
const SYSTEM_ITEMS: LibraryItem[] = (() => {
  const manifest = SYSTEM_FILES['../fixtures/system-dashboards/index.json'] as
    SystemManifest | undefined;
  return (manifest?.folders ?? []).flatMap((f) =>
    f.items.map((i) => ({
      id: `sys-${f.id}-${i.id}`,
      kind: 'dashboard' as const,
      scope: 'system' as const,
      siteId: null,
      ownerId: null,
      ownerName: null,
      name: i.name,
      folder: f.name,
      schemaVersion: 1,
      revision: 0,
      createdAt: null,
      updatedAt: null,
      doc: SYSTEM_FILES[`../fixtures/system-dashboards/${i.file}`],
    })),
  );
})();
const systemItem = (id: string) => SYSTEM_ITEMS.find((i) => i.id === id);

/**
 * Mock library. The role and user come from the mock auth session (`?mockRole=operator`). Items persist in localStorage `qtech.mock.library`, which is
 * how a page reload keeps saved dashboards. Mirrors the API: 403 / 404 / 409 / 428 rules.
 */
const STORE_KEY = 'qtech.mock.library';
const SITE = 'site1';

interface Stored extends LibraryItem {
  deleted?: boolean;
}

export const DEMO_DOC = {
  id: 'operations-overview',
  name: 'Operations overview',
  schemaVersion: 1,
  gadgets: [
    {
      id: 'load',
      type: 'kpi',
      title: 'Plant load',
      span: 3,
      sources: [],
      options: {},
      compare: 'none',
      period: 'today',
      measurement: 'p_total',
    },
    {
      id: 'energy',
      type: 'energy_kpi',
      title: 'Energy today',
      span: 3,
      sources: [],
      options: {},
      compare: 'previous',
      period: 'today_over_yesterday',
      measurement: 'e_act_del',
    },
    {
      id: 'fleet',
      type: 'fleet_health',
      title: 'Meters online',
      span: 3,
      sources: [],
      options: {},
      compare: 'none',
      period: 'today',
    },
    {
      id: 'events',
      type: 'recent_events',
      title: 'Recent events',
      span: 3,
      sources: [],
      options: {},
      compare: 'none',
      period: 'today',
    },
    {
      id: 'profile',
      type: 'line_profile',
      title: 'Load profile',
      span: 12,
      sources: [],
      options: {},
      compare: 'none',
      period: 'last_24h',
      measurement: 'p_total',
    },
  ],
};

/** One Shared dashboard so the library is not empty on a fresh demo. Same document as tools/demo/shared-demo-dashboard.json. */
export const DEMO_SHARED: Stored = {
  id: 'demo-operations-overview',
  kind: 'dashboard',
  scope: 'shared',
  siteId: SITE,
  ownerId: 'u-engineer',
  ownerName: 'Mock engineer',
  name: 'Operations overview',
  folder: 'Demo',
  schemaVersion: 1,
  revision: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  doc: DashboardDocSchema.parse(DEMO_DOC),
};

/**
 * Fixture mode only: the mockup's "Copy of Plant Summary" (route `/dashboards/my/copy-summary`), a private
 * copy of the built-in Plant Summary, so that page exists for the fidelity check.
 */
const COPY_SUMMARY_ID = 'copy-summary';
function fixtureCopy(): Stored | null {
  const src = systemItem('sys-plant-energy-summary');
  if (!src) return null;
  const now = '2026-12-03T00:00:00.000Z';
  return {
    ...src,
    id: COPY_SUMMARY_ID,
    scope: 'private',
    siteId: SITE,
    ownerId: mockUser().id,
    ownerName: mockUser().displayName,
    name: 'Copy of Plant Summary',
    folder: '',
    revision: 1,
    createdAt: now,
    updatedAt: now,
    doc: { ...(src.doc as object), id: COPY_SUMMARY_ID, name: 'Copy of Plant Summary' },
  };
}
function withFixtureCopy(items: Stored[]): Stored[] {
  if (!isFixtureMode() || items.some((i) => i.id === COPY_SUMMARY_ID)) return items;
  const copy = fixtureCopy();
  return copy ? [...items, copy] : items;
}

/**
 * Plain mock mode only (not fixture mode, so the mockup fidelity pages are unchanged): one shared saved alarm view
 * and one shared saved trend, so the `@qa` routes `/alarms/views/:id` and `/trends/my/:id` open a real item instead of
 * the not-found page. Ids and names match `QA_ALARM_VIEW` / `QA_TREND` in e2e/support/routes.ts and the items
 * `scripts/run-qa-live.mjs` seeds into the real database. A deleted item stays in the store, so it is not re-added.
 */
const QA_ALARM_VIEW_ID = '5eeda000-0000-4000-8000-00000000a001';
const QA_TREND_ID = '5eed1000-0000-4000-8000-000000000001';
const QA_STAMP = '2026-12-03T00:00:00.000Z';
const qaItem = (id: string, kind: 'alarm_view' | 'trend', name: string, doc: object): Stored => ({
  id,
  kind,
  scope: 'shared',
  siteId: SITE,
  ownerId: 'u-engineer',
  ownerName: 'Mock engineer',
  name,
  folder: '',
  schemaVersion: 1,
  revision: 1,
  createdAt: QA_STAMP,
  updatedAt: QA_STAMP,
  doc,
});
const QA_ITEMS: Stored[] = [
  qaItem(QA_ALARM_VIEW_ID, 'alarm_view', 'QA alarm view', {
    schemaVersion: 1,
    view: 'recent',
    priority: [],
    category: [],
    kind: [],
    deviceIds: [],
    nodeId: null,
    q: '',
    period: 'last_30d',
    shelved: 'exclude',
  }),
  qaItem(QA_TREND_ID, 'trend', 'QA saved trend', {
    schemaVersion: 1,
    series: [
      { source: { kind: 'device', id: 'mtr-10' }, tagKey: 'p_total', axis: 'left', style: 'line' },
    ],
    period: 'last_24h',
    compare: 'none',
    live: false,
    yAxes: {},
    showQuality: false,
  }),
];
function withQaItems(items: Stored[]): Stored[] {
  if (isFixtureMode()) return items;
  const missing = QA_ITEMS.filter((q) => !items.some((i) => i.id === q.id));
  return missing.length ? [...items, ...missing] : items;
}

let memory: Stored[] = [DEMO_SHARED];
function load(): Stored[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return withQaItems(withFixtureCopy(raw ? (JSON.parse(raw) as Stored[]) : [DEMO_SHARED]));
  } catch {
    /* fall back to memory */
  }
  return withQaItems(withFixtureCopy(memory));
}
function save(items: Stored[]): void {
  memory = items;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(items));
  } catch {
    /* memory only */
  }
}

const err = (status: number, error: string, message: string, details?: unknown) =>
  json({ statusCode: status, error, message, ...(details ? { details } : {}) }, status);

/** Mirrors apps/api/src/library/doc-validators.ts: one schema and stored version per kind. */
const DOC_VALIDATORS: Record<LibraryKind, { version: number; schema: z.ZodType }> = {
  dashboard: { version: DASHBOARD_SCHEMA_VERSION, schema: DashboardDocSchema },
  report: { version: REPORT_SCHEMA_VERSION, schema: EnergyUsageReportDocSchema },
  trend: { version: TREND_SCHEMA_VERSION, schema: TrendDocSchema },
  alarm_view: { version: ALARM_VIEW_SCHEMA_VERSION, schema: AlarmViewDocSchema },
};

/** Same text as the API's formatIssues: `path: message; ...`, without the offending values. */
const formatIssues = (e: z.ZodError): string =>
  e.issues.map((i) => `${i.path.map(String).join('.') || 'body'}: ${i.message}`).join('; ');

const docSchema = (kind: LibraryKind) => DOC_VALIDATORS[kind].schema;

const withEtag = (item: LibraryItem, status = 200) =>
  new Response(JSON.stringify(item), {
    status,
    headers: { 'Content-Type': 'application/json', ETag: `"${item.revision}"` },
  });

const summary = ({ doc: _doc, deleted: _d, ...rest }: Stored): LibraryItemSummary => {
  void _doc;
  void _d;
  return rest;
};

const visible = (i: Stored) => !i.deleted && (i.scope === 'shared' || i.ownerId === mockUser().id);

function parseIfMatch(h: string | null): number | null | 'missing' {
  if (h === null) return 'missing';
  const m = /^\s*(?:W\/)?"?(\d+)"?\s*$/.exec(h);
  return m ? Number(m[1]) : null;
}

function mayWrite(item: Stored | { scope: 'shared' | 'private' }): Response | null {
  const r = mockUser().role;
  if (item.scope === 'shared' && !hasPermission(r, 'library.write.shared'))
    return err(
      403,
      'Forbidden',
      'Only an engineer or admin can create or change shared library items',
    );
  if (!hasPermission(r, 'library.write.private'))
    return err(403, 'Forbidden', 'Your role cannot save library items');
  return null;
}

export const libraryHandler: MockHandler = ({ path, method, body, headers, url }) => {
  if (path === '/library' && method === 'GET') {
    const items = load().filter(visible);
    const kind = url.searchParams.get('kind') ?? 'dashboard';
    const of = items.filter((i) => i.kind === kind);
    return json({
      system: kind === 'dashboard' ? SYSTEM_ITEMS.map(summary) : [],
      shared: of.filter((i) => i.scope === 'shared').map(summary),
      mine: of.filter((i) => i.scope === 'private').map(summary),
    });
  }
  if (path === '/library/items' && method === 'POST') return create(body);
  const m = /^\/library\/items\/([^/]+)$/.exec(path);
  if (!m) return undefined;
  const id = decodeURIComponent(m[1]!);
  const sys = systemItem(id);
  if (sys) {
    if (method === 'GET') return withEtag(sys);
    if (['PUT', 'PATCH', 'DELETE'].includes(method))
      return err(403, 'Forbidden', 'System library items are read-only');
    return undefined;
  }
  const items = load();
  const idx = items.findIndex((i) => i.id === id && visible(i));
  if (method === 'GET')
    return idx < 0 ? notFound(`library item "${id}" not found`) : withEtag(items[idx]!);
  if (!['PUT', 'PATCH', 'DELETE'].includes(method)) return undefined;

  const ifMatch = parseIfMatch(headers.get('If-Match'));
  if (method !== 'DELETE' && ifMatch === 'missing')
    return err(428, 'Precondition Required', 'If-Match header with the item revision is required');
  if (ifMatch === null) return err(400, 'Bad Request', 'If-Match must be a revision number');
  if (idx < 0) return notFound(`library item "${id}" not found`);
  const cur = items[idx]!;
  const denied = mayWrite(cur);
  if (denied) return denied;
  if (ifMatch !== 'missing' && ifMatch !== cur.revision)
    return err(
      409,
      'Conflict',
      `The item was changed by someone else (current revision ${cur.revision})`,
      {
        currentRevision: cur.revision,
      },
    );

  const now = new Date().toISOString();
  if (method === 'DELETE') {
    items[idx] = { ...cur, deleted: true, updatedAt: now };
    save(items);
    return new Response(null, { status: 204 });
  }
  if (method === 'PUT') {
    const doc = docSchema(cur.kind).safeParse((body as { doc?: unknown } | undefined)?.doc);
    if (!doc.success) return err(400, 'Bad Request', `doc: ${formatIssues(doc.error)}`);
    items[idx] = {
      ...cur,
      doc: doc.data,
      schemaVersion: DOC_VALIDATORS[cur.kind].version,
      revision: cur.revision + 1,
      updatedAt: now,
    };
  } else {
    const ch = RenameLibraryItemRequestSchema.safeParse(body);
    if (!ch.success) return err(400, 'Bad Request', formatIssues(ch.error));
    items[idx] = {
      ...cur,
      name: ch.data.name ?? cur.name,
      folder: ch.data.folder ?? cur.folder,
      revision: cur.revision + 1,
      updatedAt: now,
    };
  }
  save(items);
  return withEtag(items[idx]!);
};

function create(body: unknown): Response {
  const parsed = CreateLibraryItemRequestSchema.safeParse(body);
  if (!parsed.success) return err(400, 'Bad Request', formatIssues(parsed.error));
  const b = parsed.data;
  const denied = mayWrite({ scope: b.scope });
  if (denied) return denied;
  const doc = docSchema(b.kind).safeParse(b.doc);
  if (!doc.success) return err(400, 'Bad Request', `doc: ${formatIssues(doc.error)}`);
  const now = new Date().toISOString();
  const item: Stored = {
    id: crypto.randomUUID(),
    kind: b.kind,
    scope: b.scope,
    siteId: b.siteId ?? SITE,
    ownerId: mockUser().id,
    ownerName: mockUser().displayName,
    name: b.name,
    folder: b.folder,
    schemaVersion: DOC_VALIDATORS[b.kind].version,
    revision: 1,
    createdAt: now,
    updatedAt: now,
    doc: doc.data,
  };
  save([...load(), item]);
  return withEtag(item, 201);
}
