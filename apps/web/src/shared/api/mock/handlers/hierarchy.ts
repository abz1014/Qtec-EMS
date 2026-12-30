import {
  HierarchyDocSchema,
  layoutHierarchy,
  validateHierarchy,
  type HierarchyDoc,
  type HierarchyResponse,
} from '@qtech-ems/contracts';
import * as engine from '../engine';
import { PLANT } from '../plants';
import { MOCK_RETIRED, mockRetiredAt, resetMockRetirement } from './devices-ext';
import { json, notFound, type MockHandler } from './types';

/** Demo names are examples only: the product is meter-agnostic and users build their own tree. */
const DEMO_SITE = 'site1';
const RETIRED = MOCK_RETIRED.placed;

const DEMO_NODES: HierarchyDoc['nodes'] = PLANT?.nodes ?? [
  { id: 'site1', parentId: null, kind: 'site', name: 'Demo Plant', deviceId: null, isTotal: false },
  {
    id: 'grid',
    parentId: 'site1',
    kind: 'supply',
    name: 'Utility Supply',
    deviceId: null,
    isTotal: false,
    ratingKv: 11,
  },
  {
    id: 'tx1',
    parentId: 'grid',
    kind: 'transformer',
    name: 'Transformer 1',
    deviceId: null,
    isTotal: false,
    ratingKv: 0.4,
    ratingKva: 1600,
  },
  {
    id: 'main',
    parentId: 'tx1',
    kind: 'meter',
    name: 'Main Incomer',
    deviceId: 'mtr-10',
    isTotal: true,
  },
  {
    id: 'prod',
    parentId: 'tx1',
    kind: 'area',
    name: 'Production',
    deviceId: null,
    isTotal: false,
  },
  {
    id: 'air',
    parentId: 'prod',
    kind: 'feeder',
    name: 'Compressed Air',
    deviceId: null,
    isTotal: false,
  },
  {
    id: 'air-m1',
    parentId: 'air',
    kind: 'meter',
    name: 'Compressor Room',
    deviceId: 'mtr-11',
    isTotal: false,
  },
  {
    id: 'util',
    parentId: 'tx1',
    kind: 'area',
    name: 'Utilities',
    deviceId: null,
    isTotal: false,
  },
  {
    id: 'util-m1',
    parentId: 'util',
    kind: 'meter',
    name: 'HVAC Plant',
    deviceId: 'mtr-12',
    isTotal: false,
  },
  {
    id: 'util-m2',
    parentId: 'util',
    kind: 'meter',
    name: RETIRED.name,
    deviceId: RETIRED.id,
    isTotal: false,
  },
];

let doc: HierarchyDoc = { siteId: DEMO_SITE, nodes: DEMO_NODES };
let revision = 1;
interface Rev {
  revision: number;
  doc: HierarchyDoc;
  createdBy: string;
  createdAt: string;
}
let history: Rev[] = [
  { revision: 1, doc, createdBy: 'engineer', createdAt: '2026-01-05T09:30:00.000Z' },
];

/** Test helper: back to the seeded demo hierarchy at revision 1. */
export function resetMockHierarchy(): void {
  resetMockRetirement();
  doc = { siteId: DEMO_SITE, nodes: DEMO_NODES };
  revision = 1;
  history = [{ revision: 1, doc, createdBy: 'engineer', createdAt: '2026-01-05T09:30:00.000Z' }];
}

/** Test helper: another engineer saves, so the next If-Match is stale. */
export function bumpMockHierarchyRevision(by = 'other.engineer'): void {
  revision += 1;
  history = [{ revision, doc, createdBy: by, createdAt: new Date().toISOString() }, ...history];
}

/** `?hierarchy=empty` shows a site nobody has configured yet (revision 0). */
const emptyRequested = () =>
  typeof location !== 'undefined' &&
  new URLSearchParams(location.search).get('hierarchy') === 'empty';

/** `?hierarchy=full` places every demo meter (the offline one included) so the single-line shows it. */
const fullRequested = () =>
  typeof location !== 'undefined' &&
  new URLSearchParams(location.search).get('hierarchy') === 'full';

export function mockHierarchy(): HierarchyResponse {
  if (fullRequested()) {
    const placed = new Set(doc.nodes.map((n) => n.deviceId));
    const extra: HierarchyDoc['nodes'] = engine
      .listDevices()
      .filter((d) => !placed.has(d.id))
      .map((d) => ({
        id: `full-${d.id}`,
        parentId: 'util',
        kind: 'meter' as const,
        name: d.name,
        deviceId: d.id,
        isTotal: false,
      }));
    const saved = doc;
    doc = { ...doc, nodes: [...doc.nodes, ...extra] };
    try {
      return respond();
    } finally {
      doc = saved;
    }
  }
  if (emptyRequested()) {
    const devices = engine.listDevices().map((d) => ({ id: d.id, name: d.name, enabled: true }));
    return { siteId: DEMO_SITE, revision: 0, nodes: [], unassigned: devices, retired: [] };
  }
  return respond();
}

/** A practice plant's breaker names: `layoutHierarchy` drops what the contract does not know yet. */
const BREAKERS = new Map(PLANT?.nodes.map((n) => [n.id, n.breakerName]));

function respond(): HierarchyResponse {
  const nodes = layoutHierarchy(doc.nodes).map((n) => {
    const breakerName = BREAKERS.get(n.id);
    return breakerName ? { ...n, breakerName } : n;
  });
  const placed = new Set(nodes.map((n) => n.deviceId).filter((d): d is string => d !== null));
  const devices = engine.listDevices().map((d) => ({ id: d.id, name: d.name, enabled: true }));
  const known = new Set(devices.map((d) => d.id));
  return {
    siteId: doc.siteId,
    revision,
    nodes,
    unassigned: devices.filter((d) => !placed.has(d.id)),
    retired: nodes
      .filter((n) => n.deviceId !== null && !known.has(n.deviceId))
      .map((n) => ({
        id: n.deviceId as string,
        name: n.name,
        enabled: false,
        nodeId: n.id,
        retiredAt: mockRetiredAt(n.deviceId as string),
      })),
    // a practice plant has no retired meters
    retiredUnplaced:
      PLANT || placed.has(MOCK_RETIRED.unplaced.id)
        ? []
        : [
            {
              ...MOCK_RETIRED.unplaced,
              enabled: false,
              retiredAt: mockRetiredAt(MOCK_RETIRED.unplaced.id),
            },
          ],
  };
}

export const hierarchyHandler: MockHandler = ({ path, method, body, headers }) => {
  if (path === '/hierarchy/revisions') {
    return json(
      history.map(({ revision: r, createdBy, createdAt }) => ({
        revision: r,
        sha256: `mock-${r}`,
        createdBy,
        createdAt,
      })),
    );
  }
  const rev = /^\/hierarchy\/revisions\/(\d+)$/.exec(path);
  if (rev) {
    const r = history.find((h) => h.revision === Number(rev[1]));
    return r
      ? json({
          revision: r.revision,
          sha256: `mock-${r.revision}`,
          createdBy: r.createdBy,
          createdAt: r.createdAt,
          doc: r.doc,
        })
      : notFound(`revision ${rev[1]} not found`);
  }
  if (path !== '/hierarchy') return undefined;
  if (method === 'PUT') return putHierarchy(body, headers.get('If-Match'));
  return json(mockHierarchy());
};

/** PUT /hierarchy with If-Match semantics (428 / 409 / 422 / 200), mirroring the API. */
function putHierarchy(body: unknown, ifMatch: string | null): Response {
  if (ifMatch === null)
    return json(
      { statusCode: 428, error: 'Precondition Required', message: 'If-Match required' },
      428,
    );
  if (Number(ifMatch.replace(/"/g, '')) !== revision)
    return json(
      {
        statusCode: 409,
        error: 'Conflict',
        message: 'Hierarchy changed',
        details: { currentRevision: revision },
      },
      409,
    );
  const parsed = HierarchyDocSchema.safeParse(body);
  if (!parsed.success)
    return json({ statusCode: 400, error: 'Bad Request', message: parsed.error.message }, 400);
  const devices = new Map(
    [...engine.listDevices().map((d) => d.id), RETIRED.id].map((id) => [id, { siteId: DEMO_SITE }]),
  );
  const issues = validateHierarchy(parsed.data, { devices });
  if (issues.length)
    return json(
      {
        statusCode: 422,
        error: 'Unprocessable Entity',
        message: 'Invalid hierarchy',
        details: { issues },
      },
      422,
    );
  doc = parsed.data;
  revision += 1;
  history = [
    { revision, doc, createdBy: 'engineer', createdAt: new Date().toISOString() },
    ...history,
  ];
  return json(respond());
}
