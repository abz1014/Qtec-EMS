import {
  AlarmAckSchema,
  AlarmRuleCreateSchema,
  AlarmRuleUpdateSchema,
  normalizeRuleParams,
  type AlarmDto,
  type AlarmRule,
} from '@qtech-ems/contracts';
import {
  MOCK_SITE,
  activeMockAlarms,
  mockAlarms,
  mockCounts,
  mockRules,
  setMockRules,
} from '../alarms';
import { currentMockRole } from './auth';
import { json, notFound, type MockHandler } from './types';

const bad = (message: string, status = 400) =>
  json(
    { statusCode: status, error: status === 422 ? 'Unprocessable Entity' : 'Bad Request', message },
    status,
  );

/** GET /alarms/active, /alarms/history, /alarms/rules and the writes. The mock does not enforce roles (the UI does). */
export const alarmsHandler: MockHandler = ({ path, method, url, body }) => {
  if (!path.startsWith('/alarms')) return undefined;
  const site = url.searchParams.get('siteId');
  if (site !== null && site !== MOCK_SITE) return notFound(`site "${site}" not found`);

  if (path === '/alarms/active' && method === 'GET') {
    const items = activeMockAlarms();
    return json({ siteId: MOCK_SITE, items, counts: mockCounts() });
  }

  if (path === '/alarms/history' && method === 'GET') {
    activeMockAlarms();
    const q = url.searchParams;
    const limit = Math.min(Number(q.get('limit') ?? 50) || 50, 200);
    const ack = q.get('acknowledged');
    const from = q.get('from');
    const filtered = mockAlarms().filter(
      (a) =>
        (!q.get('state') || a.state === q.get('state')) &&
        (!q.get('priority') || a.priority === q.get('priority')) &&
        (!q.get('kind') || a.kind === q.get('kind')) &&
        (!q.get('deviceId') || a.deviceId === q.get('deviceId')) &&
        (ack === null || (ack === 'true') === (a.acknowledgedAt !== null)) &&
        (!from || a.startedAt >= from),
    );
    const start = Number(q.get('cursor') ?? 0) || 0;
    const items = filtered.slice(start, start + limit);
    const next = start + limit < filtered.length ? String(start + limit) : null;
    return json({ items, nextCursor: next });
  }

  const ack = /^\/alarms\/([^/]+)\/ack$/.exec(path);
  if (ack && method === 'POST') {
    const parsed = AlarmAckSchema.safeParse(body ?? {});
    if (!parsed.success) return bad(parsed.error.message);
    const a: AlarmDto | undefined = mockAlarms().find((x) => x.id === ack[1]);
    if (!a) return notFound(`alarm "${ack[1]}" not found`);
    if (!a.acknowledgedAt) {
      a.acknowledgedAt = new Date().toISOString();
      a.acknowledgedBy = currentMockRole();
      a.ackNote = parsed.data.note ? parsed.data.note : null;
    }
    return json(a, 201);
  }

  if (path === '/alarms/rules' && method === 'GET')
    return json({ siteId: MOCK_SITE, rules: mockRules() });

  if (path === '/alarms/rules' && method === 'POST') {
    const parsed = AlarmRuleCreateSchema.safeParse(body);
    if (!parsed.success) return bad(parsed.error.message);
    const b = parsed.data;
    const p = normalizeRuleParams(b.kind, b.params);
    if (!p.ok) return bad(p.error, 422);
    if (b.scopeNodeId && b.kind === 'demand_mdi')
      return bad('the demand rule applies to the whole site only', 422);
    if (mockRules().some((r) => r.kind === b.kind && r.scopeNodeId === (b.scopeNodeId ?? null)))
      return json(
        {
          statusCode: 409,
          error: 'Conflict',
          message: 'a rule of this kind already exists for this scope',
        },
        409,
      );
    const rule: AlarmRule = {
      id: `mock-rule-${crypto.randomUUID()}`,
      siteId: MOCK_SITE,
      kind: b.kind,
      scopeNodeId: b.scopeNodeId ?? null,
      enabled: b.enabled ?? true,
      priority: b.priority,
      params: p.params,
      raiseDelayS: b.raiseDelayS ?? 5,
      clearDelayS: b.clearDelayS ?? 10,
      updatedAt: new Date().toISOString(),
    };
    setMockRules([...mockRules(), rule]);
    return json(rule, 201);
  }

  const one = /^\/alarms\/rules\/([^/]+)$/.exec(path);
  if (one) {
    const cur = mockRules().find((r) => r.id === one[1]);
    if (!cur) return notFound(`rule "${one[1]}" not found`);
    if (method === 'DELETE') {
      setMockRules(mockRules().filter((r) => r.id !== cur.id));
      return json({ ok: true });
    }
    if (method === 'PUT') {
      const parsed = AlarmRuleUpdateSchema.safeParse(body);
      if (!parsed.success) return bad(parsed.error.message);
      let params = parsed.data.params;
      if (params) {
        const p = normalizeRuleParams(cur.kind, params);
        if (!p.ok) return bad(p.error, 422);
        params = p.params;
      }
      const next: AlarmRule = {
        ...cur,
        ...parsed.data,
        params: params ?? cur.params,
        updatedAt: new Date().toISOString(),
      };
      setMockRules(mockRules().map((r) => (r.id === cur.id ? next : r)));
      return json(next);
    }
  }
  return undefined;
};
