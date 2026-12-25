import {
  ENERGY_HELD_TEXT,
  ALARM_KIND_INFO,
  AlarmRuleDocSchema,
  AlarmRulePatchSchema,
  RULE_PREVIEW_DAYS,
  RULE_PREVIEW_TYPES,
  type AlarmRulePreviewDto,
  incomerDeviceIds,
  type AlarmRuleV2Dto,
  type HierarchyResponse,
} from '@qtech-ems/contracts';
import { indexHierarchy } from '@/shared/hierarchy/model';
import { MOCK_SITE, mockRuleRevision, mockRules } from '../alarms';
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
const SITE = MOCK_SITE;

/** The API's `formatIssues`: zod issues as "path: message", without the offending values. */
export const formatIssues = (err: { issues: { path: PropertyKey[]; message: string }[] }): string =>
  err.issues.map((i) => `${i.path.map(String).join('.') || 'body'}: ${i.message}`).join('; ');

/** The API's 409 text for a stale If-Match. */
export const conflict = (currentRevision: number) =>
  json(
    {
      statusCode: 409,
      error: 'Conflict',
      message: `rule was changed by someone else (current revision ${currentRevision}); reload and retry`,
      details: { currentRevision },
    },
    409,
  );

const DEMAND_422 =
  'the demand rule applies to the whole site or to a node (pin one meter with `source`)';
const NOT_DEMAND_400 = 'source applies to demand_mdi rule documents only';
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
  // A whole-site rule accepts any live device of the site, placed or not (the API's rule).
  if (nodeId !== null && !meterIdsUnder(h, nodeId).has(deviceId))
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
  // The engine evaluates enabled rules only, so only an enabled rule can be "unresolved"; the text is the API's.
  const why = !r.enabled
    ? null
    : src?.mode === 'meter'
      ? pinProblem(r.scopeNodeId, src.deviceId)
      : r.type === 'demand_mdi'
        ? noIncomer(r.scopeNodeId)
        : null;
  return why ? { ...rest, unresolvedReason: why } : rest;
}

/** The API's reason when a demand rule in sum mode has no incomer to read, or null. */
function noIncomer(nodeId: string | null): string | null {
  const h = currentHierarchy();
  const idx = indexHierarchy(h);
  const start = nodeId ?? idx.root?.id ?? null;
  const ids =
    start && idx.byId.has(start) ? incomerDeviceIds(h.nodes, start, idx.retiredDeviceIds) : [];
  return ids.length > 0 ? null : 'no incomer (Total meter) measures the rule node';
}

/** The API's 16 built-in rules (`system-rules.ts`): read-only here, the mock lists them and does not edit them. */
const BUILT_IN: {
  id: string;
  name: string;
  type: string;
  priority: AlarmRuleV2Dto['priority'];
  category?: AlarmRuleV2Dto['category'];
}[] = [
  { id: 'sys.comm_lost', name: 'Meter communication lost', type: 'comm_loss', priority: 'high' },
  { id: 'sys.live_source', name: 'Live data source unavailable', type: 'system', priority: 'high' },
  { id: 'sys.stale', name: 'Stale values', type: 'stale', priority: 'low' },
  {
    id: 'sys.data_health',
    name: 'Data health below 90 % (1 h)',
    type: 'data_health',
    priority: 'medium',
  },
  {
    id: 'sys.counter_reset',
    name: 'Counter reset',
    type: 'counter_reset',
    priority: 'low',
    category: 'diagnostics',
  },
  { id: 'sys.collector_restarted', name: 'Collector restarted', type: 'system', priority: 'info' },
  { id: 'sys.collector_stopped', name: 'Collector stopped', type: 'system', priority: 'medium' },
  { id: 'sys.engine_paused', name: 'Alarm evaluation paused', type: 'system', priority: 'info' },
  { id: 'sys.write_failures', name: 'Alarm write failures', type: 'system', priority: 'high' },
  { id: 'sys.chattering', name: 'Alarm chattering', type: 'system', priority: 'info' },
  {
    id: 'sys.rule_unresolved',
    name: 'Rule has no meters to evaluate',
    type: 'system',
    priority: 'info',
  },
  {
    id: 'sys.demand_peak_reset',
    name: 'Demand peak reset',
    type: 'system',
    priority: 'info',
    category: 'diagnostics',
  },
  { id: 'sys.line_down', name: 'Line or gateway down', type: 'system', priority: 'high' },
  { id: 'sys.line_gap', name: 'Data gap after line outage', type: 'system', priority: 'low' },
  { id: 'sys.partial_read', name: 'Partial read', type: 'system', priority: 'medium' },
  { id: 'sys.energy_held', name: ENERGY_HELD_TEXT, type: 'system', priority: 'medium' },
];

/** What `GET /alarms/rules?include=all` returns: rule documents, the W5 rules (`legacy`) and the built-in rules. */
function allRules(): AlarmRuleV2Dto[] {
  const w5: AlarmRuleV2Dto[] = mockRules().map((r) => ({
    id: r.id,
    siteId: r.siteId,
    name: ALARM_KIND_INFO[r.kind].label,
    type: r.kind,
    category: r.kind === 'demand_mdi' ? 'energy' : 'general',
    enabled: r.enabled,
    priority: r.priority,
    scopeNodeId: r.scopeNodeId,
    doc: { kind: r.kind, params: r.params, raiseDelayS: r.raiseDelayS, clearDelayS: r.clearDelayS },
    revision: mockRuleRevision(r.id),
    builtIn: false,
    legacy: true,
    updatedAt: r.updatedAt,
  }));
  const builtIn: AlarmRuleV2Dto[] = BUILT_IN.map((b) => ({
    id: b.id,
    siteId: SITE,
    name: b.name,
    type: b.type,
    category: b.category ?? 'system_health',
    enabled: true,
    priority: b.priority,
    scopeNodeId: null,
    doc: { schemaVersion: 1, builtIn: true, id: b.id, type: b.type, name: b.name },
    revision: 0,
    builtIn: true,
    legacy: false,
    updatedAt: null,
  }));
  return [...mockRuleDocs(), ...w5, ...builtIn].map(present);
}

/** The API's 422 text for a rule type that cannot be previewed (`alarm-rules.preview.ts`). */
export const PREVIEW_UNSUPPORTED = 'Preview is not available for this rule type';
const DAY_MS = 86_400_000;

/** Live meters a previewed rule covers: its chosen meters, the meters below its node, or every live meter. */
function previewDevices(doc: {
  scope: { kind: string; id?: string; ids?: string[] };
}): { id: string; name: string }[] {
  const h = currentHierarchy();
  const idx = indexHierarchy(h);
  const names = new Map(
    h.nodes.flatMap((n) => (n.deviceId ? [[n.deviceId, n.name] as const] : [])),
  );
  const live = (id: string) => names.has(id) && !idx.retiredDeviceIds.has(id);
  const ids =
    doc.scope.kind === 'devices'
      ? (doc.scope.ids ?? [])
      : [...meterIdsUnder(h, doc.scope.kind === 'node' ? (doc.scope.id ?? null) : null)];
  return ids.filter(live).map((id) => ({ id, name: names.get(id)! }));
}

/**
 * POST /alarms/rules/preview. The mock cannot read history, so the counts are fixed samples (4, 2, 1 pick-ups on
 * the first three meters in scope); the status codes and texts are the API's: 400 for a bad document, 422 for a
 * type that cannot be previewed.
 */
function previewRule(body: unknown) {
  const parsed = AlarmRuleDocSchema.safeParse(body);
  if (!parsed.success) return bad(formatIssues(parsed.error));
  const d = parsed.data;
  if (!(RULE_PREVIEW_TYPES as readonly string[]).includes(d.type))
    return bad(PREVIEW_UNSUPPORTED, 422);
  const devs = previewDevices(d as never).slice(0, 3);
  const perDevice = devs.map((v, i) => ({
    deviceId: v.id,
    deviceName: v.name,
    count: [4, 2, 1][i]!,
  }));
  const to = new Date();
  const out: AlarmRulePreviewDto = {
    count: perDevice.reduce((n, p) => n + p.count, 0),
    perDevice,
    from: new Date(to.getTime() - RULE_PREVIEW_DAYS * DAY_MS).toISOString(),
    to: to.toISOString(),
    devicesEvaluated: previewDevices(d as never).length,
    estimate: true,
    approximations:
      'Estimate from 1-minute min/max history, not the live engine: a minute stands for its readings, the deadband and delays are applied to whole minutes, and a minute without a good reading ends an alarm.',
  };
  return json(out);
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
    return json({ siteId: SITE, rules: allRules() });
  }
  if (path === '/alarms/rules' && method === 'POST') {
    if (typeof body !== 'object' || body === null || !('type' in body)) return undefined;
    const parsed = AlarmRuleDocSchema.safeParse(body);
    if (!parsed.success) return bad(formatIssues(parsed.error));
    const d = parsed.data;
    if (d.type === 'demand_mdi' && d.scope.kind === 'devices') return bad(DEMAND_422, 422);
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
  if (path === '/alarms/rules/preview' && method === 'POST') return previewRule(body);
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
      ? conflict(cur.revision)
      : null;
  };
  if (method === 'GET') return json(present(cur));
  if (method === 'DELETE') {
    const clash = stale();
    if (clash) return clash;
    setMockRuleDocs(mockRuleDocs().filter((r) => r.id !== id));
    return json({ ok: true });
  }
  if (method === 'PATCH') {
    const parsed = AlarmRulePatchSchema.safeParse(body ?? {});
    if (!parsed.success) return bad(formatIssues(parsed.error));
    const p = parsed.data;
    if (p.source !== undefined) {
      if (cur.type !== 'demand_mdi') return bad(NOT_DEMAND_400);
      if (p.source.mode === 'meter') {
        const why = pinProblem(cur.scopeNodeId, p.source.deviceId);
        if (why) return bad(why);
      }
    }
    const clash = stale();
    if (clash) return clash;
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
    if (!parsed.success) return bad(formatIssues(parsed.error));
    const d = parsed.data;
    if (d.type !== cur.type) return bad('the rule type cannot change', 422);
    if (d.type === 'demand_mdi' && d.scope.kind === 'devices') return bad(DEMAND_422, 422);
    if (d.type === 'demand_mdi' && d.source?.mode === 'meter') {
      const why = pinProblem(nodeOfScope(d), d.source.deviceId);
      if (why) return bad(why);
    }
    const clash = stale();
    if (clash) return clash;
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
