import {
  AUDIT_EXPORT_MAX_ROWS,
  AuditListQuerySchema,
  type AuditAction,
  type AuditEventDto,
} from '@qtech-ems/contracts';
import { json, type MockHandler } from './types';

/**
 * Mock audit log (owner: R1b): a deterministic seed of events over the last 12 days, filtered like the
 * API (`from` inclusive, `to` exclusive, `action`, `actor`, `targetType`, `targetId`, keyset `before` on the
 * id, `limit`) with `GET /audit/export` as CSV (PKT and UTC columns, formula prefix, 100 000 row cap).
 */
const SEED: ReadonlyArray<{
  action: AuditAction;
  actor: string | null;
  targetType: string | null;
  targetId: string | null;
  detail: unknown;
}> = [
  { action: 'login_ok', actor: 'admin', targetType: 'user', targetId: 'u-admin', detail: null },
  {
    action: 'login_fail',
    actor: null,
    targetType: 'user',
    targetId: 'ghost',
    detail: { reason: 'unknown user' },
  },
  {
    action: 'settings_update',
    actor: 'engineer',
    targetType: 'site',
    targetId: 'site1',
    detail: {
      contractMdiKw: 1100,
      voltageWarnPct: 5,
      previous: { contractMdiKw: 1000, voltageWarnPct: null },
    },
  },
  {
    action: 'hierarchy.save',
    actor: 'engineer',
    targetType: 'site',
    targetId: 'site1',
    detail: { revision: 4, nodes: 17 },
  },
  {
    action: 'alarm_ack',
    actor: 'operator',
    targetType: 'alarm',
    targetId: 'a-1042',
    detail: { note: 'Checked on site' },
  },
  {
    action: 'alarm_rule_update',
    actor: 'engineer',
    targetType: 'alarm_rule',
    targetId: 'r-voltage',
    detail: { priority: 'high' },
  },
  {
    action: 'user_create',
    actor: 'admin',
    targetType: 'user',
    targetId: 'u-viewer',
    detail: { role: 'viewer' },
  },
  {
    action: 'tariff_update',
    actor: 'engineer',
    targetType: 'setting',
    targetId: 'tariff_doc',
    detail: { offPeakRatePerKwh: 32 },
  },
  {
    action: 'weather_location_update',
    actor: 'engineer',
    targetType: 'setting',
    targetId: 'weather_location',
    detail: { name: 'Lahore' },
  },
  {
    action: 'library_create',
    actor: 'engineer',
    targetType: 'library_item',
    targetId: 'lib-7',
    detail: { kind: 'dashboard' },
  },
  {
    action: 'report_run',
    actor: 'operator',
    targetType: 'report',
    targetId: 'energy-usage',
    detail: null,
  },
  { action: 'logout', actor: 'operator', targetType: 'user', targetId: 'u-operator', detail: null },
];

const NOW = Date.now();
const MIN = 60_000;
const EVENTS: AuditEventDto[] = Array.from({ length: 400 }, (_, i) => {
  const s = SEED[(i * 7) % SEED.length]!;
  return {
    id: String(400 - i),
    time: new Date(NOW - (i + 1) * 45 * MIN).toISOString(),
    action: s.action,
    actorId: s.actor ? `u-${s.actor}` : null,
    actorName: s.actor,
    targetType: s.targetType,
    targetId: s.targetId,
    detail: s.detail,
    ip: s.actor ? `10.0.0.${10 + (i % 5)}` : '203.0.113.9',
  };
});

const csvCell = (v: unknown): string => {
  let s = v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

function pkt(iso: string): string {
  return new Date(Date.parse(iso) + 5 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ');
}

function filtered(url: URL) {
  const raw: Record<string, string | string[]> = {};
  for (const k of new Set(url.searchParams.keys())) {
    const all = url.searchParams.getAll(k);
    raw[k] = all.length > 1 ? all : all[0]!;
  }
  const parsed = AuditListQuerySchema.safeParse(raw);
  if (!parsed.success) return null;
  const q = parsed.data;
  const from = q.from ? Date.parse(q.from) : -Infinity;
  const to = q.to ? Date.parse(q.to) : Infinity;
  const rows = EVENTS.filter(
    (e) =>
      Date.parse(e.time) >= from &&
      Date.parse(e.time) < to &&
      (!q.action?.length || q.action.includes(e.action)) &&
      (!q.actor || e.actorName === q.actor || e.actorId === q.actor) &&
      (!q.targetType || e.targetType === q.targetType) &&
      (!q.targetId || e.targetId === q.targetId) &&
      (!q.before || Number(e.id) < Number(q.before)),
  );
  return { q, rows };
}

export const auditHandler: MockHandler = ({ path, method, url }) => {
  if (method !== 'GET') return undefined;
  if (path === '/audit/export') {
    const f = filtered(url);
    if (!f) return json({ statusCode: 400, error: 'Bad Request', message: 'invalid query' }, 400);
    const rows = f.rows.slice(0, AUDIT_EXPORT_MAX_ROWS);
    const head = [
      'id',
      'time_pkt',
      'time_utc',
      'action',
      'actor',
      'target_type',
      'target_id',
      'ip',
      'detail',
    ];
    const body = rows.map((e) =>
      [e.id, pkt(e.time), e.time, e.action, e.actorName, e.targetType, e.targetId, e.ip, e.detail]
        .map(csvCell)
        .join(','),
    );
    return new Response([head.join(','), ...body].join('\r\n'), {
      status: 200,
      headers: { 'Content-Type': 'text/csv; charset=utf-8' },
    });
  }
  if (path !== '/audit') return undefined;
  const f = filtered(url);
  if (!f) return json({ statusCode: 400, error: 'Bad Request', message: 'invalid query' }, 400);
  const page = f.rows.slice(0, f.q.limit);
  return json({
    events: page,
    nextBefore: f.rows.length > page.length ? page[page.length - 1]!.id : null,
  });
};
