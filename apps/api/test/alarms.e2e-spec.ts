import { randomBytes, randomUUID } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, ROLES, Role, SESSION_COOKIE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { AlarmEngineService } from '../src/alarms/alarm-engine.service';
import {
  AlarmInstanceRepository,
  IncidentRepository,
  type AlarmPickupInput,
} from '../src/app-db/alarm.repositories';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { LiveRelayService } from '../src/live/live-relay.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const CSRF = { [CSRF_HEADER]: CSRF_VALUE };
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const tag = (value: number) => ({ value, quality: 'good', time: 'T', age_ms: 1 });
const snapshot = (online: boolean, tags: Record<string, number>) =>
  JSON.stringify({
    devices: {
      'mtr-10': {
        online,
        tags: Object.fromEntries(Object.entries(tags).map(([k, v]) => [k, tag(v)])),
      },
    },
  });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

describe('alarms e2e (host, list, ack, rules, incidents)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let host: AlarmEngineService;
  let relay: LiveRelayService;
  let instances: AlarmInstanceRepository;
  let incidents: IncidentRepository;
  let pg: Client;
  const tokens = new Map<string, string>();
  const NOW = Date.now();
  const minutesAgo = (m: number) => new Date(NOW - m * 60_000);

  const call = async (
    who: string | null,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    opts: { body?: unknown; ifMatch?: string | number } = {},
  ) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...CSRF,
        ...(who ? { cookie: `${SESSION_COOKIE}=${tokens.get(who)}` } : {}),
        ...(opts.ifMatch === undefined ? {} : { 'if-match': String(opts.ifMatch) }),
      },
      ...(opts.body === undefined ? {} : { payload: opts.body as object }),
    });
    return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : null) as Body };
  };
  const as = (who: string) => ({
    get: (u: string) => call(who, 'GET', u),
    post: (u: string, body?: unknown, ifMatch?: string | number) =>
      call(who, 'POST', u, { body: body ?? {}, ...(ifMatch === undefined ? {} : { ifMatch }) }),
    put: (u: string, body: unknown, ifMatch?: string | number) =>
      call(who, 'PUT', u, { body, ...(ifMatch === undefined ? {} : { ifMatch }) }),
    patch: (u: string, body: unknown, ifMatch?: string | number) =>
      call(who, 'PATCH', u, { body, ...(ifMatch === undefined ? {} : { ifMatch }) }),
    del: (u: string) => call(who, 'DELETE', u),
  });
  const eng = as('u-engineer');
  const op = as('u-operator');
  const viewer = as('u-viewer');

  const pick = (over: Partial<AlarmPickupInput> & { deviceId: string }): Promise<{ id: string }> =>
    instances
      .pickup({
        siteId: 's2',
        ruleId: null,
        ruleRevision: 1,
        kind: 'voltage_ln',
        level: 'hi',
        category: 'power_quality',
        tagKey: 'v_an',
        priority: 'high',
        direction: 'high',
        unit: 'V',
        setpoint: 100,
        value: 120,
        at: minutesAgo(30),
        ...over,
      })
      .then((r) => r.alarm);

  beforeAll(async () => {
    fixture = await createFixture(adminDsn as string);
    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'on',
      liveUrl: undefined,
      alarmEvalMs: 0,
    });
    const users = app.get(UserRepository);
    const sessions = app.get(SessionRepository);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    for (const role of ROLES as readonly Role[]) {
      const u = await users.create({
        username: `u-${role}`,
        displayName: `u-${role}`,
        role,
        passwordHash: '!',
      });
      const token = randomBytes(32).toString('base64url');
      await sessions.create({
        tokenHash: hashToken(token),
        userId: u.id,
        expiresAt: new Date(Date.now() + 3_600_000),
        ip: null,
        userAgent: null,
      });
      tokens.set(`u-${role}`, token);
    }
    pg = new Client({ connectionString: fixture.dsn });
    await pg.connect();
    // a second site keeps the seeded rows away from the host's own alarms (system rules belong to the first site)
    await pg.query(`INSERT INTO site (id, name) VALUES ('s2', 'Second site')`);
    host = app.get(AlarmEngineService);
    relay = app.get(LiveRelayService);
    instances = app.get(AlarmInstanceRepository);
    incidents = app.get(IncidentRepository);
    await host.ready;
  });

  afterAll(async () => {
    await pg?.end();
    await app?.close();
    await fixture?.drop();
  });

  // ------------------------------------------------------------------------------------------ role matrix

  it('role matrix: reads need a session, acknowledge needs operator, rule writes need engineer', async () => {
    expect((await call(null, 'GET', '/alarms')).status).toBe(401);
    expect((await call(null, 'GET', '/incidents')).status).toBe(401);
    for (const url of [
      '/alarms?siteId=s2',
      '/alarms/counts?siteId=s2',
      '/alarms/active?siteId=s2',
      '/alarms/history?siteId=s2',
      '/incidents?siteId=s2',
      '/alarms/rules?siteId=s2',
    ]) {
      expect((await viewer.get(url)).status).toBe(200);
    }
    expect((await viewer.get(`/alarms/${UNKNOWN}`)).status).toBe(404);
    expect((await viewer.post('/alarms/ack', { ids: [UNKNOWN] })).status).toBe(403);
    expect((await viewer.post(`/alarms/${UNKNOWN}/ack`)).status).toBe(403);
    expect((await op.post('/alarms/ack', { ids: [UNKNOWN] })).status).toBe(201);
    expect((await op.post(`/alarms/${UNKNOWN}/ack`)).status).toBe(404);
    const doc = { type: 'comm_loss', name: 'Role test', priority: 'low' };
    for (const who of [viewer, op]) {
      expect((await who.post('/alarms/rules?siteId=s2', doc)).status).toBe(403);
      expect((await who.patch('/alarms/rules/sys.comm_lost', { enabled: false })).status).toBe(403);
      expect((await who.put(`/alarms/rules/${UNKNOWN}`, doc)).status).toBe(403);
      expect((await who.del(`/alarms/rules/${UNKNOWN}`)).status).toBe(403);
    }
    expect((await op.get('/alarms/rules?siteId=s1&include=all')).status).toBe(200);
  });

  // ---------------------------------------------------------------------------- views and counts (AD-B3)

  describe('list views and counts', () => {
    const ids: Record<string, string> = {};

    beforeAll(async () => {
      const seed = async (
        name: string,
        deviceId: string,
        level: AlarmPickupInput['level'],
        priority: AlarmPickupInput['priority'],
        ago: number,
        direction: AlarmPickupInput['direction'] = 'high',
      ) => {
        ids[name] = (await pick({ deviceId, level, priority, direction, at: minutesAgo(ago) })).id;
      };
      await seed('h1', 'mtr-10', 'hi', 'high', 50);
      await seed('m1', 'mtr-10', 'lo', 'medium', 45, 'low');
      await seed('l1', 'mtr-10', 'hihi', 'low', 40);
      await seed('i1', 'empty-1', 'hi', 'info', 35);
      await seed('r1', 'empty-1', 'lo', 'high', 30, 'low');
      await seed('s1', 'empty-1', 'hihi', 'high', 25);
      await seed('x1', 'empty-1', 'lolo', 'high', 20);
      await seed('n1', 'mtr-10', 'lolo', 'medium', 15);
      const actor = { by: 'seed', actorId: null, note: null, at: minutesAgo(10) };
      await instances.ack(ids['m1']!, actor, null); // active_acked
      await instances.dropout(ids['r1']!, minutesAgo(9), 90); // rtn_unacked
      await instances.shelve(ids['s1']!, {
        until: new Date(NOW + 3_600_000),
        by: 'seed',
        note: 'noisy',
        actorId: null,
        at: minutesAgo(8),
      });
      await instances.setSuppressed(ids['x1']!, true, minutesAgo(7));
      await instances.dropout(ids['n1']!, minutesAgo(6), 90);
      await instances.ack(ids['n1']!, actor, null); // normal
    });

    const list = async (q: string) => {
      const r = await viewer.get(`/alarms?siteId=s2&limit=100&${q}`);
      expect(r.status).toBe(200);
      return r.body as { items: Body[]; nextCursor: string | null; counts: Body };
    };
    const names = (items: Body[]) =>
      items.map((i) => Object.keys(ids).find((k) => ids[k] === i.id)).sort();

    it('counts follow AD-B3: shelved and suppressed are out, info is not in H/M/L, cleared-unacked counts', async () => {
      const r = await viewer.get('/alarms/counts?siteId=s2');
      expect(r.body).toEqual({ high: 2, medium: 1, low: 1, info: 1, unacked: 4, shelved: 1 });
      expect((await list('view=active')).counts).toEqual(r.body);
    });

    it('serves the views', async () => {
      expect(names((await list('view=active')).items)).toEqual(['h1', 'i1', 'l1', 'm1']);
      expect(names((await list('view=unacked')).items)).toEqual(['h1', 'i1', 'l1', 'r1']);
      expect(names((await list('view=recent')).items)).toEqual([
        'h1',
        'i1',
        'l1',
        'm1',
        'n1',
        'r1',
      ]);
      expect(names((await list('view=all')).items)).toEqual([
        'h1',
        'i1',
        'l1',
        'm1',
        'n1',
        'r1',
        'x1',
      ]);
      expect(names((await list('view=all&shelved=include')).items)).toEqual([
        'h1',
        'i1',
        'l1',
        'm1',
        'n1',
        'r1',
        's1',
        'x1',
      ]);
      expect(names((await list('view=all&shelved=only')).items)).toEqual(['s1']);
      expect((await list('view=system_health')).items).toHaveLength(0);
    });

    it('filters by priority, device, category, kind and text', async () => {
      expect(names((await list('view=all&priority=info')).items)).toEqual(['i1']);
      expect(names((await list('view=active&priority=high,medium')).items)).toEqual(['h1', 'm1']);
      expect(names((await list('view=active&deviceId=empty-1')).items)).toEqual(['i1']);
      expect((await list('view=all&category=energy')).items).toHaveLength(0);
      expect((await list('view=all&kind=comm_loss')).items).toHaveLength(0);
      expect(names((await list('view=active&q=EMPTY')).items)).toEqual(['i1']);
      expect((await viewer.get('/alarms?priority=urgent')).status).toBe(400);
      expect((await viewer.get('/alarms?limit=7')).status).toBe(400);
      expect((await viewer.get('/alarms?cursor=zzz')).status).toBe(400);
      expect((await viewer.get('/alarms?nodeId=ghost')).status).toBe(400);
    });

    it('shows the v2 alarm shape', async () => {
      const items = (await list('view=active')).items;
      expect(items.find((i) => i.id === ids['h1'])).toMatchObject({
        kind: 'voltage_ln',
        ruleType: 'voltage_ln',
        level: 'hi',
        category: 'power_quality',
        priority: 'high',
        state: 'active',
        ackState: 'active_unacked',
        deviceId: 'mtr-10',
        occurrences: 1,
        highlighted: false,
        suppressed: false,
        shelvedUntil: null,
        revision: expect.any(Number),
        peakValue: 120,
        extremeValue: 120,
        threshold: 100,
      });
      expect(items.find((i) => i.id === ids['m1'])).toMatchObject({
        ackState: 'active_acked',
        acknowledgedBy: 'seed',
      });
    });

    it('keeps the W5 /alarms/active and /alarms/history shapes (info alarms are v2 only)', async () => {
      const act = (await viewer.get('/alarms/active?siteId=s2')).body;
      expect(act.items.map((i: Body) => i.priority).sort()).toEqual(['high', 'low', 'medium']);
      expect(act.counts).toEqual({ high: 1, medium: 1, low: 1, unacknowledged: 2 });
      const hist = (await viewer.get('/alarms/history?siteId=s2&state=cleared&limit=50')).body;
      expect(hist.items.map((i: Body) => i.id).sort()).toEqual([ids['n1'], ids['r1']].sort());
      expect(hist.items[0]).not.toHaveProperty('level');
      const acked = (await viewer.get('/alarms/history?siteId=s2&acknowledged=true')).body;
      expect(acked.items.map((i: Body) => i.id).sort()).toEqual([ids['m1'], ids['n1']].sort());
    });

    it('acknowledges with If-Match: 409 on a stale revision, ok, then already; audited once', async () => {
      const id = ids['h1']!;
      const before = (await viewer.get(`/alarms/${id}`)).body;
      expect(before.alarm.ackState).toBe('active_unacked');
      const stale = await op.post(`/alarms/${id}/ack`, { note: 'x' }, before.alarm.revision + 7);
      expect(stale.status).toBe(409);
      expect(stale.body.details.currentRevision).toBe(before.alarm.revision);
      expect((await op.post(`/alarms/${id}/ack`, {}, 'abc')).status).toBe(400);
      const ok = await op.post(
        `/alarms/${id}/ack`,
        { note: 'checking the feeder' },
        before.alarm.revision,
      );
      expect(ok.status).toBe(201);
      expect(ok.body).toMatchObject({
        ackState: 'active_acked',
        acknowledgedBy: 'u-operator',
        ackNote: 'checking the feeder',
      });
      // acknowledged already: no revision check, no second audit entry
      const again = await op.post(`/alarms/${id}/ack`, { note: 'again' }, before.alarm.revision);
      expect(again.status).toBe(201);
      expect(again.body.ackNote).toBe('checking the feeder');
      const audit = await pg.query(
        `SELECT actor_name, detail FROM app.audit_event WHERE action = 'alarm_ack' AND target_id = $1`,
        [id],
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0].actor_name).toBe('u-operator');
      expect(audit.rows[0].detail).toMatchObject({ note: 'checking the feeder', priority: 'high' });
      expect((await op.post(`/alarms/${UNKNOWN}/ack`)).status).toBe(404);
      expect((await op.post('/alarms/not-a-uuid/ack')).status).toBe(404);
      const d = (await viewer.get(`/alarms/${id}`)).body;
      expect(d.transitions.map((t: Body) => t.kind)).toEqual(['ack', 'pickup']);
      expect(d.rule).toBeNull();
      expect(d.incident).toBeNull();
    });

    it('acknowledges in bulk with one outcome per id and one audit entry', async () => {
      const res = await op.post('/alarms/ack', {
        ids: [ids['l1'], ids['i1'], ids['m1'], UNKNOWN, 'not-a-uuid', ids['l1']],
        note: 'bulk',
      });
      expect(res.status).toBe(201);
      const outcome = (id: string) => res.body.results.find((r: Body) => r.id === id)?.outcome;
      expect(outcome(ids['l1']!)).toBe('ok');
      expect(outcome(ids['i1']!)).toBe('ok');
      expect(outcome(ids['m1']!)).toBe('already');
      expect(outcome(UNKNOWN)).toBe('not_found');
      expect(outcome('not-a-uuid')).toBe('not_found');
      expect(res.body.results).toHaveLength(5); // the duplicate id is answered once
      expect(res.body.acked).toBe(2);
      const audit = await pg.query(
        `SELECT actor_name, detail FROM app.audit_event WHERE action = 'alarm_ack_bulk' AND detail->>'note' = 'bulk'`,
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0].detail).toMatchObject({ requested: 6, acked: 2, note: 'bulk' });
      expect([...audit.rows[0].detail.ids].sort()).toEqual([ids['i1'], ids['l1']].sort());
      expect((await op.post('/alarms/ack', { ids: [] })).status).toBe(400);
      expect((await op.post('/alarms/ack', { ids: ['a'], extra: 1 })).status).toBe(400);
      expect((await viewer.get('/alarms/counts?siteId=s2')).body.unacked).toBe(1); // r1 only
    });
  });

  // ----------------------------------------------------------------------------------- microsecond keyset

  describe('history keyset', () => {
    const rows: string[] = [];

    beforeAll(async () => {
      // twelve alarms inside one millisecond: only a microsecond-exact key pages them without skip or repeat
      for (let k = 1; k <= 12; k++) {
        const a = await pick({
          deviceId: `dk${String(k).padStart(2, '0')}`,
          kind: 'frequency',
          level: 'hi',
          tagKey: 'freq',
          at: minutesAgo(600),
        });
        await pg.query(
          `UPDATE app.alarm SET last_pickup_at = $2::timestamptz, started_at = $2::timestamptz WHERE id = $1`,
          [a.id, `2026-12-01T09:00:00.123${String(k).padStart(3, '0')}Z`],
        );
        rows.push(a.id);
      }
    });

    it('pages /alarms without skipping or repeating rows that differ only in microseconds', async () => {
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const r: Body = await viewer.get(
          `/alarms?siteId=s2&view=all&kind=frequency&limit=10${cursor ? `&cursor=${cursor}` : ''}`,
        );
        expect(r.status).toBe(200);
        seen.push(...r.body.items.map((i: Body) => i.id));
        cursor = r.body.nextCursor;
        pages++;
      } while (cursor && pages < 5);
      expect(pages).toBe(2);
      expect(seen).toEqual([...rows].reverse());
    });

    it('pages the W5 history the same way', async () => {
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const r: Body = await viewer.get(
          `/alarms/history?siteId=s2&kind=frequency&limit=5${cursor ? `&cursor=${cursor}` : ''}`,
        );
        expect(r.status).toBe(200);
        seen.push(...r.body.items.map((i: Body) => i.id));
        cursor = r.body.nextCursor;
        pages++;
      } while (cursor && pages < 6);
      expect(seen).toEqual([...rows].reverse());
      expect((await viewer.get('/alarms/history?siteId=s2&cursor=zzz')).status).toBe(400);
    });

    it('pages the transition feed', async () => {
      const first = (await viewer.get('/alarms/history?siteId=s2&format=transitions&limit=5')).body;
      expect(first.items).toHaveLength(5);
      expect(first.nextCursor).toEqual(expect.any(String));
      const next = (
        await viewer.get(
          `/alarms/history?siteId=s2&format=transitions&limit=5&cursor=${first.nextCursor}`,
        )
      ).body;
      expect(next.items[0].id).not.toBe(first.items[4].id);
      expect(first.items[0]).toMatchObject({
        kind: expect.any(String),
        alarmId: expect.any(String),
      });
      expect((await viewer.get('/alarms/history?format=transitions&cursor=zzz')).status).toBe(400);
    });
  });

  // ------------------------------------------------------------------------------------------------ incidents

  it('lists and reads incidents', async () => {
    const a = await pick({ deviceId: 'inc-dev-1', kind: 'rate_of_change', tagKey: 'p_total' });
    const b = await pick({ deviceId: 'inc-dev-2', kind: 'rate_of_change', tagKey: 'p_total' });
    const inc = await incidents.create({
      siteId: 's2',
      signature: 'sig-1',
      category: 'power_quality',
      title: 'Two meters',
      startedAt: minutesAgo(20),
      maxPriority: 'high',
    });
    await incidents.attach(inc.id, a.id);
    await incidents.attach(inc.id, b.id);
    const closed = await incidents.create({
      siteId: 's2',
      signature: 'sig-2',
      category: 'energy',
      title: 'Older',
      startedAt: minutesAgo(90),
      maxPriority: 'low',
    });
    await incidents.close(closed.id, minutesAgo(80));

    const idsOf = (r: { body: Body }) => r.body.items.map((i: Body) => i.id);
    const all = await viewer.get('/incidents?siteId=s2');
    expect(idsOf(all)).toEqual([inc.id, closed.id]);
    expect(all.body.items[0]).toMatchObject({
      title: 'Two meters',
      alarmCount: 2,
      deviceCount: 2,
      endedAt: null,
      maxPriority: 'high',
    });
    expect(idsOf(await viewer.get('/incidents?siteId=s2&open=true'))).toEqual([inc.id]);
    expect(idsOf(await viewer.get('/incidents?siteId=s2&open=false'))).toEqual([closed.id]);
    const p1 = (await viewer.get('/incidents?siteId=s2&limit=1')).body;
    expect(p1.items).toHaveLength(1);
    const p2 = (await viewer.get(`/incidents?siteId=s2&limit=1&cursor=${p1.nextCursor}`)).body;
    expect(p2.items[0].id).toBe(closed.id);
    expect(p2.nextCursor).toBeNull();
    const one = await viewer.get(`/incidents/${inc.id}`);
    expect(one.status).toBe(200);
    expect([...one.body.alarmIds].sort()).toEqual([a.id, b.id].sort());
    expect((await viewer.get(`/incidents/${UNKNOWN}`)).status).toBe(404);
    expect((await viewer.get('/incidents/zzz')).status).toBe(404);
    expect((await viewer.get('/incidents?cursor=zzz')).status).toBe(400);
    const detail = (await viewer.get(`/alarms/${a.id}`)).body;
    expect(detail.incident).toMatchObject({ id: inc.id, title: 'Two meters' });
  });

  // ---------------------------------------------------------------------------------------------------- rules

  describe('rules', () => {
    let docRuleId = '';
    const doc = {
      type: 'threshold',
      name: 'High L1 voltage',
      priority: 'high',
      tagKey: 'v_an',
      levels: { hi: { setpoint: 250, priority: 'high' } },
      scope: { kind: 'devices', ids: ['mtr-10'] },
      delayOnS: 0,
      delayOffS: 0,
    };

    it('seeds the W5 rules and lists built-in rules with include=all', async () => {
      const w5 = await eng.get('/alarms/rules?siteId=s1');
      expect(w5.body.rules.map((x: Body) => x.kind).sort()).toEqual([
        'comm_loss',
        'frequency',
        'power_factor',
        'voltage_ln',
      ]);
      const all = (await eng.get('/alarms/rules?siteId=s1&include=all')).body;
      // 4 W5 rules + the seeded demand rule document (B2.6w: the W5 demand rule is retired)
      expect(all.rules.filter((r: Body) => !r.builtIn)).toHaveLength(5);
      expect(all.rules.filter((r: Body) => r.legacy && r.type === 'demand_mdi')).toHaveLength(0);
      expect(all.rules.filter((r: Body) => !r.legacy && r.type === 'demand_mdi')).toHaveLength(1);
      expect(all.rules.filter((r: Body) => r.builtIn).map((r: Body) => r.id)).toEqual(
        expect.arrayContaining(['sys.comm_lost', 'sys.engine_paused', 'sys.write_failures']),
      );
      expect(all.rules.find((r: Body) => r.type === 'voltage_ln')).toMatchObject({
        legacy: true,
        revision: 1,
      });
      expect((await eng.get('/alarms/rules?siteId=nope')).status).toBe(404);
    });

    it('creates a document rule (audited), reads it back and validates the document', async () => {
      const res = await eng.post('/alarms/rules', { ...doc, siteId: 's1' });
      expect(res.status).toBe(201);
      docRuleId = res.body.id;
      expect(res.body).toMatchObject({
        type: 'threshold',
        name: 'High L1 voltage',
        category: 'power_quality',
        legacy: false,
        builtIn: false,
        revision: 1,
        enabled: true,
      });
      expect(res.body.doc).toMatchObject({ id: docRuleId, siteId: 's1', tagKey: 'v_an' });
      expect((await viewer.get(`/alarms/rules/${docRuleId}`)).body.id).toBe(docRuleId);
      expect((await viewer.get('/alarms/rules?siteId=s1')).body.rules).toHaveLength(4); // W5 list: legacy rules only
      const audit = await pg.query(
        `SELECT detail FROM app.audit_event WHERE action = 'alarm_rule_create' AND target_id = $1`,
        [docRuleId],
      );
      expect(audit.rows).toHaveLength(1);

      expect((await eng.post('/alarms/rules', { ...doc, levels: {} })).status).toBe(400);
      expect((await eng.post('/alarms/rules', { ...doc, siteId: 's1', extra: 1 })).status).toBe(
        400,
      );
      expect(
        (
          await eng.post('/alarms/rules', {
            ...doc,
            siteId: 's1',
            scope: { kind: 'node', id: 'ghost' },
          })
        ).status,
      ).toBe(422);
      expect(
        (
          await eng.post('/alarms/rules', {
            ...doc,
            siteId: 's1',
            scope: { kind: 'devices', ids: ['ghost'] },
          })
        ).status,
      ).toBe(422);
    });

    it('a demand rule pins a meter that must exist (400), and sum is the default', async () => {
      const demand = {
        type: 'demand_mdi',
        name: 'MDI',
        priority: 'high',
        scope: { kind: 'all' },
        siteId: 's1',
      };
      expect(
        (
          await eng.post('/alarms/rules', {
            ...demand,
            source: { mode: 'meter', deviceId: 'ghost' },
          })
        ).status,
      ).toBe(400);
      expect((await eng.post('/alarms/rules', { ...demand, source: { mode: 'avg' } })).status).toBe(
        400,
      );
      const ok = await eng.post('/alarms/rules', { ...demand, source: { mode: 'sum' } });
      expect(ok.status).toBe(201);
      expect(
        (
          await eng.patch(`/alarms/rules/${ok.body.id}`, {
            source: { mode: 'meter', deviceId: 'ghost' },
          })
        ).status,
      ).toBe(400);
      expect((await eng.del(`/alarms/rules/${ok.body.id}`)).status).toBe(200);
    });

    it('PATCH changes enabled and priority with If-Match, built-in rules included (audited)', async () => {
      const off = await eng.patch(`/alarms/rules/${docRuleId}`, { enabled: false }, 1);
      expect(off.status).toBe(200);
      expect(off.body).toMatchObject({ enabled: false, revision: 2 });
      expect(off.body.doc.enabled).toBe(false);
      expect((await eng.patch(`/alarms/rules/${docRuleId}`, { enabled: true }, 1)).status).toBe(
        409,
      );
      const on = await eng.patch(
        `/alarms/rules/${docRuleId}`,
        { enabled: true, priority: 'medium' },
        2,
      );
      expect(on.body).toMatchObject({ enabled: true, priority: 'medium', revision: 3 });
      expect((await eng.patch(`/alarms/rules/${docRuleId}`, {})).status).toBe(400);
      expect((await eng.patch(`/alarms/rules/${docRuleId}`, { name: 'x' })).status).toBe(400);
      expect((await eng.patch(`/alarms/rules/${UNKNOWN}`, { enabled: true })).status).toBe(404);

      const sys = await eng.patch('/alarms/rules/sys.comm_lost?siteId=s1', { priority: 'medium' });
      expect(sys.status).toBe(200);
      expect(sys.body).toMatchObject({ id: 'sys.comm_lost', builtIn: true, priority: 'medium' });
      expect(sys.body.revision).toBeGreaterThanOrEqual(1);
      const listed = (await eng.get('/alarms/rules?siteId=s1&include=all')).body.rules.find(
        (r: Body) => r.id === 'sys.comm_lost',
      );
      expect(listed.priority).toBe('medium');
      expect((await eng.patch('/alarms/rules/sys.nope?siteId=s1', { enabled: false })).status).toBe(
        404,
      );
      // a uuid rule belongs to one site: a different siteId is a 400; built-ins exist for the first site only (422)
      expect(
        (await eng.patch(`/alarms/rules/${docRuleId}?siteId=s2`, { enabled: true })).status,
      ).toBe(400);
      expect(
        (await eng.patch('/alarms/rules/sys.comm_lost?siteId=s2', { enabled: false })).status,
      ).toBe(422);
      const audited = await pg.query(
        `SELECT detail FROM app.audit_event WHERE action = 'alarm_rule_update' AND target_id = 'sys.comm_lost'`,
      );
      expect(audited.rows.some((r) => r.detail.siteId === 's1')).toBe(true);

      const actions = await pg.query(
        `SELECT action FROM app.audit_event WHERE action IN ('alarm_rule_enable','alarm_rule_disable','alarm_rule_update')`,
      );
      expect(actions.rows.map((r) => r.action)).toEqual(
        expect.arrayContaining(['alarm_rule_disable', 'alarm_rule_update']),
      );
    });

    it('PUT: W5 parameters for a W5 rule, a full document for a document rule', async () => {
      const volt = (await eng.get('/alarms/rules?siteId=s1')).body.rules.find(
        (r: Body) => r.kind === 'voltage_ln',
      );
      const upd = await eng.put(`/alarms/rules/${volt.id}`, {
        params: { tolPct: 20 },
        priority: 'medium',
      });
      expect(upd.status).toBe(200);
      expect(upd.body).toMatchObject({
        priority: 'medium',
        params: { nominalV: null, tolPct: 20 },
      });
      expect((await eng.put(`/alarms/rules/${volt.id}`, { params: { tolPct: -1 } })).status).toBe(
        422,
      );
      expect((await eng.put(`/alarms/rules/${volt.id}`, { priority: 'urgent' })).status).toBe(400);
      expect((await eng.put(`/alarms/rules/${docRuleId}`, { priority: 'low' })).status).toBe(422);
      const replaced = await eng.put(`/alarms/rules/${docRuleId}`, {
        type: 'threshold',
        name: 'Renamed',
        priority: 'low',
        tagKey: 'v_an',
        levels: { hi: { setpoint: 260, priority: 'low' } },
      });
      expect(replaced.status).toBe(200);
      expect(replaced.body).toMatchObject({ name: 'Renamed', priority: 'low' });
      expect(replaced.body.doc.levels.hi.setpoint).toBe(260);
      expect(
        (
          await eng.put(`/alarms/rules/${docRuleId}`, {
            type: 'stale',
            name: 's',
            priority: 'low',
            tagKey: 'v_an',
            maxAgeS: 60,
          })
        ).status,
      ).toBe(422);
      expect((await eng.put('/alarms/rules/nope', { enabled: true })).status).toBe(404);
    });

    it('deletes document rules (audited) and refuses built-in rules', async () => {
      expect((await eng.del('/alarms/rules/sys.comm_lost')).status).toBe(422);
      expect((await eng.del(`/alarms/rules/${docRuleId}`)).status).toBe(200);
      expect((await eng.del(`/alarms/rules/${docRuleId}`)).status).toBe(404);
      expect((await eng.get(`/alarms/rules/${docRuleId}`)).status).toBe(404);
      const audit = await pg.query(
        `SELECT 1 FROM app.audit_event WHERE action = 'alarm_rule_delete' AND target_id = $1`,
        [docRuleId],
      );
      expect(audit.rows).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------------------------- the host, end to end

  it('evaluates a rule on live data: pick-up, acknowledge, clear, with stored rows', async () => {
    const rule = (
      await eng.post('/alarms/rules', {
        type: 'threshold',
        siteId: 's1',
        name: 'Flow rule',
        priority: 'high',
        tagKey: 'v_an',
        levels: { hi: { setpoint: 250, priority: 'high' } },
        scope: { kind: 'devices', ids: ['mtr-10'] },
      })
    ).body;
    let t = Date.now();
    host.now = () => t;
    const tick = async () => {
      t += 1000;
      await host.tick(t);
      await host.flush();
    };
    try {
      relay.onMessage('snapshot', snapshot(true, { v_an: 230 }));
      await tick();
      expect(
        (await viewer.get('/alarms?siteId=s1&kind=threshold&view=all')).body.items,
      ).toHaveLength(0);

      relay.onMessage('snapshot', snapshot(true, { v_an: 262 }));
      await tick();
      const l = (await viewer.get('/alarms?siteId=s1&kind=threshold')).body;
      expect(l.items).toHaveLength(1);
      const a = l.items[0];
      expect(a).toMatchObject({
        ruleId: rule.id,
        ruleName: 'Flow rule',
        level: 'hi',
        deviceId: 'mtr-10',
        deviceName: 'Meter 10',
        occurrences: 1,
        highlighted: true,
        ackState: 'active_unacked',
        peakValue: 262,
        threshold: 250,
      });
      expect(l.counts.high).toBeGreaterThanOrEqual(1);
      expect(host.liveOf(a.id)).toMatchObject({ occurrences: 1, highlighted: true });

      const ack = await op.post(`/alarms/${a.id}/ack`, { note: 'on it' }, a.revision);
      expect(ack.status).toBe(201);
      expect(host.engine.snapshots().find((s) => s.ruleId === rule.id)?.state).toBe('active_acked');

      relay.onMessage('snapshot', snapshot(true, { v_an: 230 }));
      await tick();
      const done = (await viewer.get(`/alarms/${a.id}`)).body;
      expect(done.alarm).toMatchObject({ state: 'cleared', ackState: 'normal', extremeValue: 262 });
      expect(done.transitions.map((x: Body) => x.kind)).toEqual(
        expect.arrayContaining(['ack', 'dropout', 'pickup']),
      );
      expect(done.rule).toMatchObject({ id: rule.id, name: 'Flow rule', builtIn: false });

      // deleting the rule leaves the history alone
      expect((await eng.del(`/alarms/rules/${rule.id}`)).status).toBe(200);
      expect((await viewer.get(`/alarms/${a.id}`)).status).toBe(200);
    } finally {
      host.now = () => Date.now();
    }
  });

  it('unknown alarm ids are 404, never database errors', async () => {
    expect((await viewer.get(`/alarms/${randomUUID()}`)).status).toBe(404);
    expect((await viewer.get('/alarms/not-a-uuid')).status).toBe(404);
  });
});
