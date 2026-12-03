import {
  CreateLibraryItemRequestSchema,
  DashboardDocSchema,
  EnergyUsageReportDocSchema,
  REPORT_SCHEMA_VERSION,
  RenameLibraryItemRequestSchema,
  hasPermission,
  type LibraryItem,
  type LibraryItemSummary,
} from '@qtech-ems/contracts';
import { mockUser } from './auth';
import { json, notFound, type MockHandler } from './types';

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

let memory: Stored[] = [DEMO_SHARED];
function load(): Stored[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? (JSON.parse(raw) as Stored[]) : [DEMO_SHARED];
  } catch {
    /* fall back to memory */
  }
  return memory;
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

const docSchema = (kind: string) =>
  kind === 'report' ? EnergyUsageReportDocSchema : DashboardDocSchema;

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
      system: [],
      shared: of.filter((i) => i.scope === 'shared').map(summary),
      mine: of.filter((i) => i.scope === 'private').map(summary),
    });
  }
  if (path === '/library/items' && method === 'POST') return create(body);
  const m = /^\/library\/items\/([^/]+)$/.exec(path);
  if (!m) return undefined;
  const id = decodeURIComponent(m[1]!);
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
    if (!doc.success) return err(400, 'Bad Request', `doc: ${doc.error.message}`);
    items[idx] = { ...cur, doc: doc.data, revision: cur.revision + 1, updatedAt: now };
  } else {
    const ch = RenameLibraryItemRequestSchema.safeParse(body);
    if (!ch.success) return err(400, 'Bad Request', ch.error.message);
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
  if (!parsed.success) return err(400, 'Bad Request', parsed.error.message);
  const b = parsed.data;
  const denied = mayWrite({ scope: b.scope });
  if (denied) return denied;
  const doc = docSchema(b.kind).safeParse(b.doc);
  if (!doc.success) return err(400, 'Bad Request', `doc: ${doc.error.message}`);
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
    schemaVersion: b.kind === 'report' ? REPORT_SCHEMA_VERSION : 1,
    revision: 1,
    createdAt: now,
    updatedAt: now,
    doc: doc.data,
  };
  save([...load(), item]);
  return withEtag(item, 201);
}
