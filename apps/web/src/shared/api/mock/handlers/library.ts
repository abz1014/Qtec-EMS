import {
  CreateLibraryItemRequestSchema,
  DashboardDocSchema,
  RenameLibraryItemRequestSchema,
  hasPermission,
  permissionsForRole,
  type LibraryItem,
  type LibraryItemSummary,
  type Role,
} from '@qtech-ems/contracts';
import { json, notFound, type MockHandler } from './types';

/**
 * Mock auth + library. The role comes from localStorage `qtech.mock.role` (default engineer) so e2e tests
 * and developers can try operator behaviour. Items persist in localStorage `qtech.mock.library`, which is
 * how a page reload keeps saved dashboards. Mirrors the API: 403 / 404 / 409 / 428 rules.
 */
const ROLE_KEY = 'qtech.mock.role';
const STORE_KEY = 'qtech.mock.library';
const SITE = 'site1';
const ME = {
  id: '11111111-1111-4111-8111-111111111111',
  username: 'mock',
  displayName: 'Mock User',
};

interface Stored extends LibraryItem {
  deleted?: boolean;
}

function role(): Role {
  try {
    const r = localStorage.getItem(ROLE_KEY);
    if (r === 'viewer' || r === 'operator' || r === 'engineer' || r === 'admin') return r;
  } catch {
    /* storage unavailable */
  }
  return 'engineer';
}

let memory: Stored[] = [];
function load(): Stored[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? (JSON.parse(raw) as Stored[]) : [];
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

const visible = (i: Stored) => !i.deleted && (i.scope === 'shared' || i.ownerId === ME.id);

function parseIfMatch(h: string | null): number | null | 'missing' {
  if (h === null) return 'missing';
  const m = /^\s*(?:W\/)?"?(\d+)"?\s*$/.exec(h);
  return m ? Number(m[1]) : null;
}

function mayWrite(item: Stored | { scope: 'shared' | 'private' }): Response | null {
  const r = role();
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
  if (path === '/auth/me' && method === 'GET') {
    const r = role();
    return json({
      user: { ...ME, role: r },
      permissions: permissionsForRole(r),
      authEnabled: false,
    });
  }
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
    const doc = DashboardDocSchema.safeParse((body as { doc?: unknown } | undefined)?.doc);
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
  const doc = DashboardDocSchema.safeParse(b.doc);
  if (!doc.success) return err(400, 'Bad Request', `doc: ${doc.error.message}`);
  const now = new Date().toISOString();
  const item: Stored = {
    id: crypto.randomUUID(),
    kind: b.kind,
    scope: b.scope,
    siteId: b.siteId ?? SITE,
    ownerId: ME.id,
    ownerName: ME.displayName,
    name: b.name,
    folder: b.folder,
    schemaVersion: 1,
    revision: 1,
    createdAt: now,
    updatedAt: now,
    doc: doc.data,
  };
  save([...load(), item]);
  return withEtag(item, 201);
}
