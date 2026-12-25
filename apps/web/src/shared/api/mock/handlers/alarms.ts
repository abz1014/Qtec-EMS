import {
  AlarmAckSchema,
  AlarmListQuerySchema,
  AlarmRuleCreateSchema,
  AlarmRuleUpdateSchema,
  ALARM_KIND_INFO,
  ShelveRequestSchema,
  hasPermission,
  normalizeRuleParams,
  type AlarmCategory,
  type AlarmDto,
  type AlarmKind,
  type EventItem,
  type HierarchyDoc,
  type AlarmRule,
  type AlarmTransitionDto,
} from '@qtech-ems/contracts';
import { countAlarmsAd3 } from '@/shared/alarms/counts';
import type { MockupAlarm, MockupData } from '../fixtures/mockup';
import type {
  AlarmAckResult,
  AlarmAckState,
  AlarmDetailDto,
  AlarmListResponse,
  AlarmV2Dto,
} from '@/features/alarms/v2/contract';
import {
  MOCK_SITE,
  activeMockAlarms,
  mockAlarms,
  mockCounts,
  mockRules,
  bumpMockRuleRevision,
  mockRuleRevision,
  setMockRules,
} from '../alarms';
import { alarmRuleDocsHandler, conflict as revisionConflict, formatIssues } from './alarmRuleDocs';
import { currentMockRole, mockUser } from './auth';
import { incidentOfAlarm } from './incidentModel';
import { withAlloff } from './mockAlloff';
import { json, notFound, type MockHandler } from './types';

/** The API's answer to a role that lacks the permission (`AuthGuard`): 403 with the standard error body. */
const forbidden = (message: string) => json({ statusCode: 403, error: 'Forbidden', message }, 403);

const bad = (message: string, status = 400) =>
  json(
    { statusCode: status, error: status === 422 ? 'Unprocessable Entity' : 'Bad Request', message },
    status,
  );

/** GET /alarms/active, /alarms/history, /alarms/rules and the writes. The mock does not enforce roles (the UI does). */
const legacyAlarmsHandler: MockHandler = ({ path, method, url, body, headers }) => {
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
    if (!parsed.success) return bad(formatIssues(parsed.error));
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
    if (!parsed.success) return bad(formatIssues(parsed.error));
    const b = parsed.data;
    // B2.6w: the demand rule is a rule document now; the API refuses a W5 body for it (400)
    if (b.kind === 'demand_mdi')
      return bad(
        'the demand rule is a rule document: send {"type":"demand_mdi", ...} instead of the W5 body',
      );
    const p = normalizeRuleParams(b.kind, b.params);
    if (!p.ok) return bad(p.error, 422);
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
    // The API's If-Match check (when the caller sends one): a stale revision is a 409, not a blind delete.
    const stale = () => {
      const m = headers.get('If-Match');
      return m !== null && Number(m.replace(/"/g, '')) !== mockRuleRevision(cur.id)
        ? revisionConflict(mockRuleRevision(cur.id))
        : null;
    };
    if (method === 'DELETE') {
      const clash = stale();
      if (clash) return clash;
      setMockRules(mockRules().filter((r) => r.id !== cur.id));
      return json({ ok: true });
    }
    if (method === 'PUT') {
      const parsed = AlarmRuleUpdateSchema.safeParse(body);
      if (!parsed.success) return bad(formatIssues(parsed.error));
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
      const clash = stale();
      if (clash) return clash;
      setMockRules(mockRules().map((r) => (r.id === cur.id ? next : r)));
      bumpMockRuleRevision(cur.id);
      return json(next);
    }
  }
  return undefined;
};

// ------------------------------------------------------------------------------------------ v2 alarm API

/** Where the v2 handler reads alarms from (the W5 mock store, or the fixture dataset). */
export interface AlarmsV2Source {
  /** Every alarm as a v2 DTO, built from the live store on each call. */
  alarms(): AlarmV2Dto[];
  /** Acknowledge by id; false when the alarm does not exist. */
  ack(id: string, note: string | null): boolean;
  /** Epoch ms used for shelve checks. */
  now(): number;
}

const CATEGORY_OF: Record<string, AlarmCategory> = {
  voltage_ln: 'power_quality',
  frequency: 'power_quality',
  power_factor: 'power_quality',
  demand_mdi: 'energy',
  comm_loss: 'system_health',
};

/** Revision of each alarm for If-Match; bumped by every write. Module state: one mock session. */
const revisions = new Map<string, number>();
export const mockAlarmRevision = (id: string): number => revisions.get(id) ?? 1;
export const resetMockAlarmRevisions = (): void => {
  revisions.clear();
  shelves.clear();
};
export const bumpMockAlarmRevision = (id: string): void =>
  void revisions.set(id, mockAlarmRevision(id) + 1);

/** Shelf state of each alarm (B2.6b): the end of the shelve, who and why. Module state, like the revisions. */
const shelves = new Map<string, { at: number; until: number; by: string; note: string }>();

/** The source with the shelf state applied, so lists, counts and details all see a shelved alarm (AD-B3). */
function withShelf(source: AlarmsV2Source): AlarmsV2Source {
  return {
    ...source,
    alarms: () => {
      const now = source.now();
      return source.alarms().map((a) => {
        const s = shelves.get(a.id);
        return s && s.until > now
          ? {
              ...a,
              shelvedUntil: new Date(s.until).toISOString(),
              shelvedBy: s.by,
              shelveNote: s.note,
            }
          : a;
      });
    },
  };
}

export function ackStateOf(state: string, acknowledgedAt: string | null): AlarmAckState {
  if (state === 'active') return acknowledgedAt ? 'active_acked' : 'active_unacked';
  return acknowledgedAt ? 'normal' : 'rtn_unacked';
}

/** v2 fields every mapped alarm shares; the caller overrides what it knows better. */
export function v2Defaults(a: AlarmDto, extra: Partial<AlarmV2Dto> = {}): AlarmV2Dto {
  return {
    ...a,
    level: '',
    category: CATEGORY_OF[a.kind] ?? 'general',
    ruleName: ALARM_KIND_INFO[a.kind]?.label ?? a.kind,
    ruleType: a.kind,
    ackState: ackStateOf(a.state, a.acknowledgedAt),
    lastPickupAt: a.startedAt,
    occurrences: 1,
    deviceName: a.deviceId,
    nodePath: null,
    highlighted: true,
    shelvedUntil: null,
    shelvedBy: null,
    shelveNote: null,
    suppressed: false,
    chattering: false,
    incidentId: null,
    revision: mockAlarmRevision(a.id),
    ...extra,
  };
}

/** The W5 mock store as a v2 source. */
export const w5AlarmsSource: AlarmsV2Source = {
  alarms: () => {
    activeMockAlarms();
    return mockAlarms().map((a) => v2Defaults(a));
  },
  ack: (id, note) => {
    const a = mockAlarms().find((x) => x.id === id);
    if (!a) return false;
    if (!a.acknowledgedAt) {
      a.acknowledgedAt = new Date().toISOString();
      a.acknowledgedBy = currentMockRole();
      a.ackNote = note;
    }
    return true;
  },
  now: () => Date.now(),
};

const conflict = (currentRevision: number) =>
  json(
    {
      statusCode: 409,
      error: 'Conflict',
      message: 'the alarm was changed by someone else',
      details: { currentRevision },
    },
    409,
  );

function transitionsOf(a: AlarmV2Dto): AlarmTransitionDto[] {
  const out: AlarmTransitionDto[] = [
    {
      id: `${a.id}-t1`,
      alarmId: a.id,
      time: a.startedAt,
      kind: 'pickup',
      value: a.extremeValue ?? a.peakValue,
      actorId: null,
      actorName: null,
      note: null,
    },
  ];
  if (a.acknowledgedAt)
    out.push({
      id: `${a.id}-t2`,
      alarmId: a.id,
      time: a.acknowledgedAt,
      kind: 'ack',
      value: null,
      actorId: null,
      actorName: a.acknowledgedBy,
      note: a.ackNote,
    });
  if (a.shelvedUntil)
    out.push({
      id: `${a.id}-t4`,
      alarmId: a.id,
      time: new Date(shelves.get(a.id)?.at ?? Date.parse(a.startedAt)).toISOString(),
      kind: 'shelve',
      value: null,
      actorId: null,
      actorName: a.shelvedBy,
      note: a.shelveNote,
    });
  if (a.clearedAt)
    out.push({
      id: `${a.id}-t3`,
      alarmId: a.id,
      time: a.clearedAt,
      kind: 'dropout',
      value: a.lastValue,
      actorId: null,
      actorName: null,
      note: a.detail['clearReason'] === 'raised_to_alarm' ? 'raised to alarm level' : null,
    });
  return out.sort((x, y) => y.time.localeCompare(x.time));
}

const matches = (a: AlarmV2Dto, q: string): boolean =>
  `${a.deviceName ?? ''} ${a.ruleName} ${a.kind} ${String(a.detail['message'] ?? '')}`
    .toLowerCase()
    .includes(q.toLowerCase());

/**
 * `GET /alarms?view=`, `/alarms/counts`, `/alarms/:id`, `POST /alarms/:id/ack` (If-Match) and
 * `POST /alarms/ack` over a source. Single acks without If-Match fall through to the W5 handler unless
 * `ackAlways` (fixture mode has no W5 store behind it).
 */
export function createAlarmsV2Handler(rawSource: AlarmsV2Source, ackAlways = false): MockHandler {
  const source = withShelf(withAlloff(rawSource));
  return ({ path, method, url, body, headers }) => {
    if (!path.startsWith('/alarms')) return undefined;
    const counts = () => countAlarmsAd3(source.alarms(), source.now());

    if (path === '/alarms' && method === 'GET') {
      const parsed = AlarmListQuerySchema.safeParse(Object.fromEntries(url.searchParams));
      if (!parsed.success) return bad(formatIssues(parsed.error));
      const f = parsed.data;
      const now = source.now();
      let list = source.alarms().filter((a) => {
        const unacked = a.acknowledgedAt === null;
        const active = a.state === 'active';
        if (f.view === 'active' && !active) return false;
        if (f.view === 'unacked' && !unacked) return false;
        if (f.view === 'system_health' && !(a.category === 'system_health' && (active || unacked)))
          return false;
        if (a.suppressed && f.view !== 'all') return false;
        const shelved = a.shelvedUntil !== null && Date.parse(a.shelvedUntil) > now;
        if (f.shelved === 'exclude' && shelved) return false;
        if (f.shelved === 'only' && !shelved) return false;
        if (f.priority?.length && !f.priority.includes(a.priority)) return false;
        if (f.category?.length && !f.category.includes(a.category)) return false;
        const kinds = f.kind as string[] | undefined;
        if (kinds?.length && !kinds.includes(a.ruleType) && !kinds.includes(a.kind)) return false;
        if (f.deviceId?.length && !(a.deviceId && f.deviceId.includes(a.deviceId))) return false;
        if (f.q && !matches(a, f.q)) return false;
        // As the API: the `recent` view without `from` is the last 24 h (alarm.repositories RECENT_WINDOW_MS).
        const from =
          f.from ?? (f.view === 'recent' ? new Date(now - 86_400_000).toISOString() : '');
        if (from && a.startedAt < from) return false;
        if (f.to && a.startedAt >= f.to) return false;
        return true;
      });
      list = list.sort((x, y) =>
        x.startedAt === y.startedAt
          ? y.id.localeCompare(x.id)
          : y.startedAt.localeCompare(x.startedAt),
      );
      const start = Number(f.cursor ?? 0) || 0;
      const items = list.slice(start, start + f.limit);
      const res: AlarmListResponse = {
        items,
        nextCursor: start + f.limit < list.length ? String(start + f.limit) : null,
        counts: counts(),
      };
      return json(res);
    }

    if (path === '/alarms/counts' && method === 'GET') return json(counts());

    // The API gives 403 to a viewer on both acknowledge routes (`alarms.ack` is operator and above).
    if (/^\/alarms\/(ack|[^/]+\/ack)$/.test(path) && method === 'POST') {
      if (!hasPermission(currentMockRole(), 'alarms.ack'))
        return forbidden('Your role cannot acknowledge alarms');
    }

    if (path === '/alarms/ack' && method === 'POST') {
      const ids = (body as { ids?: unknown } | undefined)?.ids;
      if (!Array.isArray(ids) || ids.length === 0 || ids.some((i) => typeof i !== 'string'))
        return bad('ids must be a non-empty list');
      const note = (body as { note?: string }).note ?? null;
      const results: AlarmAckResult[] = (ids as string[]).map((id) => {
        const cur = source.alarms().find((a) => a.id === id);
        if (!cur) return { id, outcome: 'not_found' };
        if (cur.acknowledgedAt) return { id, outcome: 'already' };
        source.ack(id, note);
        revisions.set(id, mockAlarmRevision(id) + 1);
        return { id, outcome: 'ok', alarm: source.alarms().find((a) => a.id === id)! };
      });
      return json({ acked: results.filter((r) => r.outcome === 'ok').length, results });
    }

    // Shelve (`alarms.shelve`, operator and above): POST shelves with a note, DELETE unshelves early (idempotent).
    const shelf = /^\/alarms\/([^/]+)\/shelve$/.exec(path);
    if (shelf && (method === 'POST' || method === 'DELETE')) {
      if (!hasPermission(currentMockRole(), 'alarms.shelve'))
        return forbidden('Your role cannot shelve alarms');
      const id = decodeURIComponent(shelf[1]!);
      const cur = source.alarms().find((a) => a.id === id);
      if (!cur) return notFound(`alarm "${id}" not found`);
      if (method === 'DELETE') {
        if (shelves.delete(id)) bumpMockAlarmRevision(id);
        return json(source.alarms().find((a) => a.id === id));
      }
      const parsed = ShelveRequestSchema.safeParse(body ?? {});
      if (!parsed.success) return bad(formatIssues(parsed.error));
      const ifMatch = headers.get('If-Match');
      if (ifMatch !== null && Number(ifMatch) !== mockAlarmRevision(id))
        return conflict(mockAlarmRevision(id));
      if (cur.state !== 'active' && cur.acknowledgedAt !== null)
        return json(
          {
            statusCode: 409,
            error: 'Conflict',
            message: 'alarm is cleared and acknowledged (or suppressed): nothing to shelve',
          },
          409,
        );
      shelves.set(id, {
        at: source.now(),
        until: source.now() + parsed.data.minutes * 60_000,
        by: mockUser().displayName,
        note: parsed.data.note,
      });
      bumpMockAlarmRevision(id);
      return json(source.alarms().find((a) => a.id === id));
    }

    const ack = /^\/alarms\/([^/]+)\/ack$/.exec(path);
    if (ack && method === 'POST') {
      const ifMatch = headers.get('If-Match');
      if (ifMatch === null && !ackAlways) return undefined;
      const id = decodeURIComponent(ack[1]!);
      const cur = source.alarms().find((a) => a.id === id);
      if (!cur) return notFound(`alarm "${id}" not found`);
      if (ifMatch !== null && Number(ifMatch) !== mockAlarmRevision(id))
        return conflict(mockAlarmRevision(id));
      const note = (body as { note?: string } | undefined)?.note ?? null;
      if (cur.acknowledgedAt) return json({ id, outcome: 'already' } satisfies AlarmAckResult);
      source.ack(id, note);
      revisions.set(id, mockAlarmRevision(id) + 1);
      return json({
        id,
        outcome: 'ok',
        alarm: source.alarms().find((a) => a.id === id),
      } satisfies AlarmAckResult);
    }

    const one = /^\/alarms\/([^/]+)$/.exec(path);
    if (one && method === 'GET' && !['active', 'history', 'rules', 'counts'].includes(one[1]!)) {
      const id = decodeURIComponent(one[1]!);
      const a = source.alarms().find((x) => x.id === id);
      if (!a) return notFound(`alarm "${id}" not found`);
      const res: AlarmDetailDto = {
        alarm: a,
        transitions: transitionsOf(a),
        rule: null,
        incident: incidentOfAlarm(a, source.alarms()),
      };
      return json(res);
    }
    return undefined;
  };
}

const w5V2Handler = createAlarmsV2Handler(w5AlarmsSource);

/** v2 alarm API first, then the W5 endpoints (`/alarms/active`, `/history`, `/rules`, single ack). */
export const alarmsHandler: MockHandler = (ctx) =>
  w5V2Handler(ctx) ?? alarmRuleDocsHandler(ctx) ?? legacyAlarmsHandler(ctx);

// ----------------------------------------------------------------------------------------- fixture mode

/** The mockup dataset keeps times as Pakistan wall-clock stored as UTC ms; real epochs are 5 h earlier. */
const WALL_CLOCK_SHIFT_MS = 5 * 3_600_000;
const realIso = (mockupMs: number): string =>
  new Date(mockupMs - WALL_CLOCK_SHIFT_MS).toISOString();
const PRIORITY_OF = { H: 'high', M: 'medium', L: 'low' } as const;

/** "Site / Supply / Transformer / Meter" names of a device in the hierarchy document. */
function pathOf(doc: HierarchyDoc, deviceId: string): string | null {
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const at = doc.nodes.find((n) => n.deviceId === deviceId);
  if (!at) return null;
  const names: string[] = [];
  for (let n: typeof at | undefined = at; n; n = n.parentId ? byId.get(n.parentId) : undefined)
    names.unshift(n.name);
  return names.join(' / ');
}

/**
 * The mockup's alarms (F1) as a v2 source: the six active ones and the history, with the hierarchy path of
 * each meter. Acknowledging goes to the dataset (`ackAlarm`), notes are kept beside it.
 */
export function fixtureAlarmsSource(d: MockupData, doc: HierarchyDoc): AlarmsV2Source {
  const notes = new Map<string, string>();
  const map = (a: MockupAlarm): AlarmV2Dto => {
    const lost = a.type === 'comm_loss';
    const w5: AlarmDto = {
      id: a.id,
      siteId: doc.siteId,
      ruleId: `rule-${a.type}`,
      kind: a.type as AlarmKind,
      deviceId: a.meterId,
      priority: PRIORITY_OF[a.priority],
      state: a.active ? 'active' : 'cleared',
      startedAt: realIso(a.time),
      clearedAt: !a.active && a.clearedAt ? realIso(a.clearedAt) : null,
      peakValue: a.value,
      lastValue: a.value,
      threshold: a.limit,
      unit: a.unit,
      tagKey: null,
      direction: lost ? 'lost' : /low|below/i.test(a.message) ? 'low' : 'high',
      detail: { message: a.message },
      acknowledgedAt: a.acked && a.ackedAt ? realIso(a.ackedAt) : null,
      acknowledgedBy: a.acked ? (a.ackedBy ?? 'operator') : null,
      ackNote: notes.get(a.id) ?? null,
    };
    return v2Defaults(w5, {
      ruleName: a.typeLabel,
      deviceName: a.meterId ? a.meterName : null,
      nodePath: a.meterId ? pathOf(doc, a.meterId) : null,
      ...(a.durationS !== undefined ? { durationS: a.durationS } : {}),
      ...(a.magnitudePct !== undefined ? { magnitudePct: a.magnitudePct } : {}),
      extremeValue: a.value,
    });
  };
  return {
    alarms: () => d.alarms({ kind: 'alarm' }).map(map),
    ack: (id, note) => {
      const known = d.alarms({ kind: 'alarm' }).some((a) => a.id === id);
      if (!known) return false;
      d.ackAlarm(id, 'operator');
      if (note) notes.set(id, note);
      return true;
    },
    now: () => Date.now(),
  };
}

const EVENT_KIND: [RegExp, string][] = [
  [/counter reset/i, 'counter_reset'],
  [/watchdog/i, 'watchdog_restart'],
  [/service|collector/i, 'service_start'],
  [/config|template|tariff/i, 'config_changed'],
  [/signed/i, 'user_session'],
  [/report/i, 'report_generated'],
  [/backup/i, 'backup'],
  [/gap|repaired/i, 'data_gap'],
];

/** The mockup's system events (F1) as device-event items for `GET /events`. */
export function fixtureEvents(d: MockupData): EventItem[] {
  return d.alarms({ kind: 'event' }).map((e) => ({
    id: e.id,
    time: realIso(e.time),
    deviceId: null,
    kind: EVENT_KIND.find(([re]) => re.test(e.message))?.[1] ?? 'system',
    detail: { message: e.message },
  }));
}
