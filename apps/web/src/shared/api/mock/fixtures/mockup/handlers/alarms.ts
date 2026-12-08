import {
  AlarmListQuerySchema,
  type AlarmCountsDto,
  type AlarmDto,
  type AlarmExtremeFields,
  type AlarmKind,
  type AlarmCategory,
  type AlarmPriorityV2,
  type AlarmView,
} from '@qtech-ems/contracts';
import type { AlarmType, MockupAlarm } from '../types';
import { json, notFound, type MockHandler } from '../../../handlers/types';
import { FX_SITE_ID, bad, data, isoOf, missing, toF1 } from './fxCommon';

/**
 * Priorities are the mockup's H/M/L (high/medium/low). The demo data has no info alarms, so the `info` level of
 * the v2 contract (`ALARM_PRIORITIES_V2`) is supported by the counts and filters but never produced.
 */
const PRIORITY: Record<MockupAlarm['priority'], AlarmPriorityV2> = {
  H: 'high',
  M: 'medium',
  L: 'low',
};

export const categoryOf = (type: AlarmType): AlarmCategory =>
  type === 'voltage_ln' || type === 'frequency' || type === 'power_factor'
    ? 'power_quality'
    : type === 'demand_mdi'
      ? 'energy'
      : 'system_health';

const TAG_OF: Record<AlarmType, string | null> = {
  voltage_ln: 'v_ln_avg',
  frequency: 'freq',
  power_factor: 'pf_total',
  demand_mdi: 'p_dmd_present',
  comm_loss: null,
  system: null,
};

export type FxAlarmDto = AlarmDto & AlarmExtremeFields & { category: AlarmCategory };

/** The mockup alarm (or event) as the contract's alarm instance with the redesign's extra fields. */
export function toAlarmDto(a: MockupAlarm): FxAlarmDto {
  const high = /high|above|\bover/i.test(a.message);
  const phase = /phase B/i.test(a.message)
    ? 'L2'
    : (['L1', 'L2', 'L3'] as const)[Number(a.id.replace(/\D/g, '')) % 3]!;
  return {
    id: a.id,
    siteId: FX_SITE_ID,
    ruleId: null,
    // Events are not a W5 alarm kind; kept so the "system health" and "all" views can list them.
    kind: a.type as AlarmKind,
    deviceId: a.meterId,
    priority: PRIORITY[a.priority] as AlarmDto['priority'],
    state: a.active ? 'active' : 'cleared',
    startedAt: isoOf(a.time),
    clearedAt: a.clearedAt ? isoOf(a.clearedAt) : null,
    peakValue: a.value,
    lastValue: a.value,
    threshold: a.limit,
    unit: a.unit,
    tagKey: TAG_OF[a.type],
    direction: a.type === 'comm_loss' ? 'lost' : high ? 'high' : 'low',
    detail: { message: a.message, typeLabel: a.typeLabel, meterName: a.meterName, kind: a.kind },
    acknowledgedAt: a.ackedAt ? isoOf(a.ackedAt) : null,
    acknowledgedBy: a.acked ? (a.ackedBy ?? 'operator') : null,
    ackNote: null,
    extremeValue: a.value,
    extremePhase: a.type === 'voltage_ln' ? phase : null,
    // An open communication outage reports its length at the demo data's "now" (the mockup's Communication Events
    // gadget counts it there, not at the page clock); other open alarms have no duration yet.
    durationS: a.active
      ? a.type === 'comm_loss'
        ? Math.round((data().NOW - a.time) / 1000)
        : null
      : (a.durationS ?? null),
    magnitudePct: a.magnitudePct ?? null,
    category: categoryOf(a.type),
  };
}

const matchesView = (a: MockupAlarm, view: AlarmView, from: number | null, to: number | null) => {
  switch (view) {
    case 'active':
      return a.kind === 'alarm' && a.active;
    case 'unacked':
      return a.kind === 'alarm' && !a.acked;
    case 'recent':
      return (
        a.kind === 'alarm' && (from === null || a.time >= from) && (to === null || a.time < to)
      );
    case 'system_health':
      return a.kind === 'event' || a.type === 'comm_loss';
    default:
      return true;
  }
};

/**
 * Alarm counts per AD-B3: per priority, alarms that are active OR unacknowledged (so return-to-normal but
 * unacknowledged ones count), and NOT suppressed and NOT shelved (the demo data has neither). `unacked` is the
 * unacknowledged share of that set. The demo data gives H3 / M2 / L3, unacked 7 (the mockup header shows the
 * active-only 2/2/2; that difference is a documented deviation).
 */
export function fxCounts(): AlarmCountsDto {
  const counted = data()
    .alarms({ kind: 'alarm' })
    .filter((a) => a.active || !a.acked);
  const by = (p: MockupAlarm['priority']) => counted.filter((a) => a.priority === p).length;
  return {
    high: by('H'),
    medium: by('M'),
    low: by('L'),
    // The demo data has no info alarms.
    info: 0,
    unacked: counted.filter((a) => !a.acked).length,
    shelved: 0,
  };
}

const page = <T>(items: T[], cursor: string | null, limit: number) => {
  const start = Number(cursor ?? 0) || 0;
  return {
    items: items.slice(start, start + limit),
    nextCursor: start + limit < items.length ? String(start + limit) : null,
  };
};

/** Fixture-mode handler (owner: FX2): GET /alarms (v2 list), /alarms/counts, /alarms/active, /alarms/history, acks. */
export const alarmsHandler: MockHandler = ({ path, method, url, body }) => {
  if (!path.startsWith('/alarms')) return undefined;
  const d = data();
  const q = url.searchParams;
  const site = q.get('siteId');
  if (site !== null && site !== FX_SITE_ID) return missing(`site "${site}" not found`);

  if (path === '/alarms/counts' && method === 'GET') return json(fxCounts());

  if (path === '/alarms/active' && method === 'GET') {
    const items = d.alarms({ kind: 'alarm', active: true }).map(toAlarmDto);
    const c = fxCounts();
    return json({
      siteId: FX_SITE_ID,
      items,
      counts: { high: c.high, medium: c.medium, low: c.low, unacknowledged: c.unacked },
    });
  }

  if (path === '/alarms/history' && method === 'GET') {
    const limit = Math.min(Number(q.get('limit') ?? 50) || 50, 200);
    const ack = q.get('acknowledged');
    const from = q.get('from') ? toF1(Date.parse(q.get('from')!)) : null;
    const items = d
      .alarms({ kind: 'alarm' })
      .filter(
        (a) =>
          (!q.get('state') || (a.active ? 'active' : 'cleared') === q.get('state')) &&
          (!q.get('priority') || PRIORITY[a.priority] === q.get('priority')) &&
          (!q.get('kind') || a.type === q.get('kind')) &&
          (!q.get('deviceId') || a.meterId === q.get('deviceId')) &&
          (ack === null || (ack === 'true') === a.acked) &&
          (from === null || a.time >= from),
      )
      .map(toAlarmDto);
    return json(page(items, q.get('cursor'), limit));
  }

  if (path === '/alarms' && method === 'GET') {
    const raw = Object.fromEntries(q.entries());
    const parsed = AlarmListQuerySchema.safeParse(raw);
    if (!parsed.success) return bad(parsed.error.message);
    const f = parsed.data;
    const from = f.from ? toF1(Date.parse(f.from)) : null;
    const to = f.to ? toF1(Date.parse(f.to)) : null;
    const span = f.view === 'recent' && from === null ? d.NOW - 30 * 86_400_000 : from;
    let scope: Set<string> | null = null;
    if (f.nodeId) {
      if (!d.nodes[f.nodeId] && f.nodeId !== FX_SITE_ID)
        return missing(`node "${f.nodeId}" not found`);
      // A node covers its meters and everything below it, counted once (ancestor wins); retired never count.
      scope =
        f.nodeId === FX_SITE_ID
          ? new Set(d.meters().map((m) => m.id))
          : new Set(d.nodes[f.nodeId]!.type === 'meter' ? [f.nodeId] : d.leafIdsOf(f.nodeId));
      if (f.nodeId === FX_SITE_ID || f.nodeId === d.MAIN) scope.add(d.MAIN);
    }
    const needle = f.q?.toLowerCase();
    const items = d
      .alarms()
      .filter(
        (a) =>
          matchesView(a, f.view, span, to) &&
          f.shelved !== 'only' &&
          (!f.priority?.length || f.priority.includes(PRIORITY[a.priority])) &&
          (!f.category?.length || (f.category as string[]).includes(categoryOf(a.type))) &&
          (!f.kind?.length || (f.kind as string[]).includes(a.type)) &&
          (!f.deviceId?.length || (a.meterId !== null && f.deviceId.includes(a.meterId))) &&
          (scope === null || (a.meterId !== null && scope.has(a.meterId))) &&
          (!needle ||
            `${a.meterName} ${a.message} ${a.typeLabel} ${a.id}`.toLowerCase().includes(needle)) &&
          (f.view === 'recent' || from === null || a.time >= from) &&
          (f.view === 'recent' || to === null || a.time < to),
      )
      .map(toAlarmDto);
    return json(page(items, f.cursor ?? null, f.limit));
  }

  const one = /^\/alarms\/([^/]+)\/ack$/.exec(path);
  if (one && method === 'POST') {
    const id = decodeURIComponent(one[1]!);
    if (!d.alarms().some((a) => a.id === id)) return notFound(`alarm "${id}" not found`);
    d.ackAlarm(id, 'operator');
    return json(toAlarmDto(d.alarms().find((a) => a.id === id)!), 201);
  }

  if (path === '/alarms/ack' && method === 'POST') {
    const ids = (body as { ids?: unknown } | undefined)?.ids;
    if (!Array.isArray(ids) || ids.length === 0) return bad('ids is required');
    const known = new Set(d.alarms().map((a) => a.id));
    let n = 0;
    for (const id of ids)
      if (typeof id === 'string' && known.has(id)) {
        d.ackAlarm(id, 'operator');
        n++;
      }
    return json({ acknowledged: n });
  }

  return undefined; // rules and everything else: the plain mock handlers
};
