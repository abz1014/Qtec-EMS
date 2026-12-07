import {
  AlarmRuleDocSchema,
  AlarmRulePatchSchema,
  type AlarmRuleV2Dto,
  type HierarchyResponse,
} from '@qtech-ems/contracts';
import { indexHierarchy } from '@/shared/hierarchy/model';
import { mockRuleDocs, setMockRuleDocs } from '../alarmRuleDocs';
import { isFixtureMode } from '../fixtureMode';
import { fixtureHierarchy } from '../fixtures/mockup/handlers/hierarchy';
import { mockHierarchy } from './hierarchy';
import { json, notFound, type MockHandler } from './types';

const bad = (message: string, status = 400) =>
  json(
    { statusCode: status, error: status === 422 ? 'Unprocessable Entity' : 'Bad Request', message },
    status,
  );
const SITE = 'site1';
const currentHierarchy = (): HierarchyResponse =>
  isFixtureMode() ? fixtureHierarchy() : mockHierarchy();

/** Device ids of the live and retired meters at or below a node (the whole site for null). */
function meterIdsUnder(h: HierarchyResponse, nodeId: string | null): Set<string> {
  const idx = indexHierarchy(h);
  const out = new Set<string>();
  const walk = (id: string) => {
    const n = idx.byId.get(id);
    if (n?.deviceId) out.add(n.deviceId);
    for (const c of idx.children.get(id) ?? []) walk(c.id);
  };
  const start = nodeId ?? idx.root?.id;
  if (start) walk(start);
  return out;
}

/** Why a pinned meter cannot serve a demand rule on this node (the API's wording), or null. */
function pinProblem(nodeId: string | null, deviceId: string): string | null {
  const h = currentHierarchy();
  const idx = indexHierarchy(h);
  const known = new Set([
    ...h.nodes.flatMap((n) => (n.deviceId ? [n.deviceId] : [])),
    ...h.unassigned.map((d) => d.id),
    ...h.retired.map((d) => d.id),
  ]);
  if (!known.has(deviceId)) return `pinned meter "${deviceId}" does not exist in the site`;
  if (idx.retiredDeviceIds.has(deviceId)) return `pinned meter "${deviceId}" is retired`;
  if (!meterIdsUnder(h, nodeId).has(deviceId))
    return `pinned meter "${deviceId}" is not under the rule node`;
  return null;
}

const sourceOf = (doc: Record<string, unknown>) =>
  doc['source'] as { mode: 'sum' } | { mode: 'meter'; deviceId: string } | undefined;

/** The rule as the API shows it: `unresolvedReason` while a pinned meter no longer serves the rule. */
function present(r: AlarmRuleV2Dto): AlarmRuleV2Dto {
  const { unresolvedReason: _drop, ...rest } = r;
  void _drop;
  const src = sourceOf(r.doc);
  const why = src?.mode === 'meter' ? pinProblem(r.scopeNodeId, src.deviceId) : null;
  return why ? { ...rest, unresolvedReason: why.replace(/^pinned/, 'Pinned') } : rest;
}

const nodeOfScope = (doc: { scope: { kind: string; id?: string } }): string | null =>
  doc.scope.kind === 'node' ? (doc.scope.id ?? null) : null;

/**
 * Rule documents of `/alarms/rules`: `?include=all`, GET/PUT/PATCH/DELETE of a document rule and POST with a
 * document body (`type`). Validates a pinned `source` like the API (400 with the reason). The mock does not enforce roles.
 */
export const alarmRuleDocsHandler: MockHandler = ({ path, method, url, body, headers }) => {
  if (!path.startsWith('/alarms/rules')) return undefined;
  if (path === '/alarms/rules' && method === 'GET') {
    if (url.searchParams.get('include') !== 'all') return undefined;
    return json({ siteId: SITE, rules: mockRuleDocs().map(present) });
  }
  if (path === '/alarms/rules' && method === 'POST') {
    if (typeof body !== 'object' || body === null || !('type' in body)) return undefined;
    const parsed = AlarmRuleDocSchema.safeParse(body);
    if (!parsed.success) return bad(parsed.error.message);
    const d = parsed.data;
    if (d.type === 'demand_mdi' && d.scope.kind === 'devices')
      return bad('the demand rule applies to the whole site or to a node', 422);
    if (d.type === 'demand_mdi' && d.source?.mode === 'meter') {
      const why = pinProblem(nodeOfScope(d), d.source.deviceId);
      if (why) return bad(why);
    }
    const rule: AlarmRuleV2Dto = {
      id: `mock-rule-${crypto.randomUUID()}`,
      siteId: SITE,
      name: d.name,
      type: d.type,
      category: d.category ?? (d.type === 'demand_mdi' ? 'energy' : 'general'),
      enabled: d.enabled,
      priority: d.priority,
      scopeNodeId: nodeOfScope(d),
      doc: d as unknown as Record<string, unknown>,
      revision: 1,
      builtIn: false,
      legacy: false,
      updatedAt: new Date().toISOString(),
    };
    setMockRuleDocs([...mockRuleDocs(), rule]);
    return json(present(rule), 201);
  }
  const one = /^\/alarms\/rules\/([^/]+)$/.exec(path);
  if (!one) return undefined;
  const id = decodeURIComponent(one[1]!);
  const cur = mockRuleDocs().find((r) => r.id === id);
  if (!cur) return undefined; // a W5 rule: the legacy handler answers
  const replace = (next: AlarmRuleV2Dto) =>
    setMockRuleDocs(mockRuleDocs().map((r) => (r.id === id ? next : r)));
  const stale = () => {
    const m = headers.get('If-Match');
    return m !== null && Number(m.replace(/"/g, '')) !== cur.revision
      ? json(
          {
            statusCode: 409,
            error: 'Conflict',
            message: 'The rule changed',
            details: { currentRevision: cur.revision },
          },
          409,
        )
      : null;
  };
  if (method === 'GET') return json(present(cur));
  if (method === 'DELETE') {
    setMockRuleDocs(mockRuleDocs().filter((r) => r.id !== id));
    return json({ ok: true });
  }
  if (method === 'PATCH') {
    const parsed = AlarmRulePatchSchema.safeParse(body ?? {});
    if (!parsed.success) return bad(parsed.error.message);
    const p = parsed.data;
    if (p.source !== undefined) {
      if (cur.type !== 'demand_mdi') return bad('source applies to demand rules only');
      if (p.source.mode === 'meter') {
        const why = pinProblem(cur.scopeNodeId, p.source.deviceId);
        if (why) return bad(why);
      }
    }
    const conflict = stale();
    if (conflict) return conflict;
    const doc = { ...cur.doc };
    if (p.enabled !== undefined) doc['enabled'] = p.enabled;
    if (p.priority !== undefined) doc['priority'] = p.priority;
    if (p.source !== undefined) doc['source'] = p.source;
    const next: AlarmRuleV2Dto = {
      ...cur,
      enabled: p.enabled ?? cur.enabled,
      priority: p.priority ?? cur.priority,
      doc,
      revision: cur.revision + 1,
      updatedAt: new Date().toISOString(),
    };
    replace(next);
    return json(present(next));
  }
  if (method === 'PUT') {
    const parsed = AlarmRuleDocSchema.safeParse(body);
    if (!parsed.success) return bad(parsed.error.message);
    const d = parsed.data;
    if (d.type === 'demand_mdi' && d.source?.mode === 'meter') {
      const why = pinProblem(nodeOfScope(d), d.source.deviceId);
      if (why) return bad(why);
    }
    const conflict = stale();
    if (conflict) return conflict;
    const next: AlarmRuleV2Dto = {
      ...cur,
      name: d.name,
      enabled: d.enabled,
      priority: d.priority,
      scopeNodeId: nodeOfScope(d),
      doc: d as unknown as Record<string, unknown>,
      revision: cur.revision + 1,
      updatedAt: new Date().toISOString(),
    };
    replace(next);
    return json(present(next));
  }
  return notFound(`rule "${id}" not found`);
};
