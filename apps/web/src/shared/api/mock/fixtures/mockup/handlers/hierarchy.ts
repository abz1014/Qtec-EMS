import {
  HierarchyDocSchema,
  layoutHierarchy,
  validateHierarchy,
  type HierarchyDoc,
  type HierarchyResponse,
} from '@qtech-ems/contracts';
import { json, notFound, type MockHandler } from '../../../handlers/types';
import { fixtureDevices, fixtureHierarchyDoc, FIXTURE_SITE_ID } from './topology';

/**
 * Fixture-mode hierarchy (owner: FX1): the mockup's tree in contract kinds (supply, transformer, incomer
 * meter `isTotal`, areas, meters with icons, one retired meter). Edits (PUT) are kept in memory for the
 * page session, with If-Match like the API.
 */
let doc: HierarchyDoc = fixtureHierarchyDoc();
let revision = 1;
const CREATED_AT = '2026-12-01T09:00:00.000Z';
let history = [{ revision: 1, doc, createdBy: 'engineer', createdAt: CREATED_AT }];

/** Test helper: back to the seeded tree at revision 1. */
export function resetFixtureHierarchy(): void {
  doc = fixtureHierarchyDoc();
  revision = 1;
  history = [{ revision: 1, doc, createdBy: 'engineer', createdAt: CREATED_AT }];
}

export function fixtureHierarchy(): HierarchyResponse {
  const nodes = layoutHierarchy(doc.nodes);
  const devices = fixtureDevices();
  const byId = new Map(devices.map((d) => [d.id, d]));
  const placed = new Set(nodes.map((n) => n.deviceId).filter((d): d is string => d !== null));
  const ref = (d: { id: string; name: string; enabled: boolean }) => ({
    id: d.id,
    name: d.name,
    enabled: d.enabled,
  });
  return {
    siteId: doc.siteId,
    revision,
    nodes,
    unassigned: devices.filter((d) => d.enabled && !placed.has(d.id)).map(ref),
    retired: nodes
      .filter((n) => n.deviceId !== null && byId.get(n.deviceId)?.enabled === false)
      .map((n) => ({ ...ref(byId.get(n.deviceId!)!), nodeId: n.id })),
  };
}

const err = (status: number, error: string, message: string, details?: unknown) =>
  json({ statusCode: status, error, message, ...(details ? { details } : {}) }, status);

function put(body: unknown, ifMatch: string | null): Response {
  if (ifMatch === null) return err(428, 'Precondition Required', 'If-Match required');
  if (Number(ifMatch.replace(/"/g, '')) !== revision)
    return err(409, 'Conflict', 'Hierarchy changed', { currentRevision: revision });
  const parsed = HierarchyDocSchema.safeParse(body);
  if (!parsed.success) return err(400, 'Bad Request', parsed.error.message);
  const devices = new Map(fixtureDevices().map((d) => [d.id, { siteId: FIXTURE_SITE_ID }]));
  const issues = validateHierarchy(parsed.data, { devices });
  if (issues.length) return err(422, 'Unprocessable Entity', 'Invalid hierarchy', { issues });
  doc = parsed.data;
  revision += 1;
  history = [
    { revision, doc, createdBy: 'engineer', createdAt: new Date().toISOString() },
    ...history,
  ];
  return json(fixtureHierarchy());
}

export const hierarchyHandler: MockHandler = ({ path, method, body, headers }) => {
  if (path === '/hierarchy/revisions')
    return json(
      history.map(({ revision: r, createdBy, createdAt }) => ({
        revision: r,
        sha256: `fixture-${r}`,
        createdBy,
        createdAt,
      })),
    );
  const rev = /^\/hierarchy\/revisions\/(\d+)$/.exec(path);
  if (rev) {
    const r = history.find((h) => h.revision === Number(rev[1]));
    return r
      ? json({ ...r, sha256: `fixture-${r.revision}` })
      : notFound(`revision ${rev[1]} not found`);
  }
  if (path !== '/hierarchy') return undefined;
  if (method === 'PUT') return put(body, headers.get('If-Match'));
  return json(fixtureHierarchy());
};
