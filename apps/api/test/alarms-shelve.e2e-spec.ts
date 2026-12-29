import { randomBytes, randomUUID } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, ROLES, Role, SESSION_COOKIE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { AlarmEngineService } from '../src/alarms/alarm-engine.service';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { LiveRelayService } from '../src/live/live-relay.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const CSRF = { [CSRF_HEADER]: CSRF_VALUE };
const tag = (value: number) => ({ value, quality: 'good', time: 'T', age_ms: 1 });
const snapshot = (tags: Record<string, number>) =>
  JSON.stringify({
    devices: {
      'mtr-10': {
        online: true,
        tags: Object.fromEntries(Object.entries(tags).map(([k, v]) => [k, tag(v)])),
      },
    },
  });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

/** B2.6a1: POST/DELETE /alarms/:id/shelve on live alarms (AD-B3: shelved alarms leave the counts). */
describe('alarm shelve API e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let host: AlarmEngineService;
  let relay: LiveRelayService;
  let pg: Client;
  const tokens = new Map<string, string>();

  const call = async (
    who: string,
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    opts: { body?: unknown; ifMatch?: string | number } = {},
  ) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...CSRF,
        cookie: `${SESSION_COOKIE}=${tokens.get(who)}`,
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
    del: (u: string) => call(who, 'DELETE', u),
  });
  const eng = as('u-engineer');
  const op = as('u-operator');
  const viewer = as('u-viewer');

  // test clock: the engine and the expiry follow `t`
  let t = Date.now();
  const tick = async (ms = 1000) => {
    t += ms;
    await host.tick(t);
    await host.flush();
  };
  const counts = async () => (await viewer.get('/alarms/counts?siteId=s1')).body;
  const audit = async (action: string, id: string) =>
    (
      await pg.query(
        `SELECT actor_name, detail FROM app.audit_event WHERE action = $1 AND target_id = $2`,
        [action, id],
      )
    ).rows;

  let alarm: Body;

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
    host = app.get(AlarmEngineService);
    relay = app.get(LiveRelayService);
    await host.ready;
    host.now = () => t;
    const rule = await eng.post('/alarms/rules', {
      type: 'threshold',
      siteId: 's1',
      name: 'Shelve rule',
      priority: 'high',
      tagKey: 'v_an',
      levels: { hi: { setpoint: 250, priority: 'high' } },
      scope: { kind: 'devices', ids: ['mtr-10'] },
    });
    expect(rule.status).toBe(201);
    relay.onMessage('snapshot', snapshot({ v_an: 230 }));
    await tick();
    relay.onMessage('snapshot', snapshot({ v_an: 262 }));
    await tick();
    const l = (await viewer.get('/alarms?siteId=s1&kind=threshold')).body;
    expect(l.items).toHaveLength(1);
    alarm = l.items[0];
  });

  afterAll(async () => {
    if (host) host.now = () => Date.now();
    await pg?.end();
    await app?.close();
    await fixture?.drop();
  });

  it('a viewer gets 403 on shelve and unshelve; an operator is let in', async () => {
    const body = { minutes: 30, note: 'x' };
    expect((await viewer.post(`/alarms/${alarm.id}/shelve`, body)).status).toBe(403);
    expect((await viewer.del(`/alarms/${alarm.id}/shelve`)).status).toBe(403);
    expect((await op.post(`/alarms/${randomUUID()}/shelve`, body)).status).toBe(404);
    expect((await op.del('/alarms/not-a-uuid/shelve')).status).toBe(404);
  });

  it('validates the body: at most 24 h, at least 5 min, a note is required (400)', async () => {
    const url = `/alarms/${alarm.id}/shelve`;
    expect((await op.post(url, { minutes: 1441, note: 'too long' })).status).toBe(400);
    expect((await op.post(url, { minutes: 4, note: 'too short' })).status).toBe(400);
    expect((await op.post(url, { minutes: 30 })).status).toBe(400);
    expect((await op.post(url, { minutes: 30, note: '   ' })).status).toBe(400);
    expect((await op.post(url, { minutes: 30, note: 'x'.repeat(501) })).status).toBe(400);
    expect((await op.post(url, { minutes: 30, note: 'ok', extra: 1 })).status).toBe(400);
    expect((await op.post(url, { minutes: 30, note: 'ok' }, 'abc')).status).toBe(400);
    expect((await viewer.get(`/alarms/${alarm.id}`)).body.alarm.shelvedUntil).toBeNull();
  });

  it('a stale If-Match is 409 and shelves nothing', async () => {
    const before = await counts();
    const r = await op.post(
      `/alarms/${alarm.id}/shelve`,
      { minutes: 30, note: 'stale' },
      alarm.revision + 9,
    );
    expect(r.status).toBe(409);
    expect(r.body.details.currentRevision).toBe(alarm.revision);
    expect(await counts()).toEqual(before);
    expect(await audit('alarm_shelve', alarm.id)).toHaveLength(0);
  });

  it('a shelve leaves the counts at once, audited, with a shelve transition', async () => {
    // acknowledge first: the old ack state must come back after the shelve
    const acked = await op.post(`/alarms/${alarm.id}/ack`, { note: 'seen' });
    expect(acked.status).toBe(201);
    const before = await counts();
    expect(before.high).toBeGreaterThanOrEqual(1);
    const cur = (await viewer.get(`/alarms/${alarm.id}`)).body.alarm;
    const r = await op.post(
      `/alarms/${alarm.id}/shelve`,
      { minutes: 5, note: 'nuisance during maintenance' },
      cur.revision,
    );
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({
      id: alarm.id,
      shelvedBy: 'u-operator',
      shelveNote: 'nuisance during maintenance',
      ackState: 'active_acked',
    });
    expect(Date.parse(r.body.shelvedUntil)).toBe(t + 5 * 60_000);
    expect(r.body.revision).toBeGreaterThan(cur.revision);
    const after = await counts();
    expect(after.high).toBe(before.high - 1);
    expect(after.shelved).toBe(before.shelved + 1);
    const rows = await audit('alarm_shelve', alarm.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].actor_name).toBe('u-operator');
    expect(rows[0].detail).toMatchObject({ minutes: 5, note: 'nuisance during maintenance' });
    const d = (await viewer.get(`/alarms/${alarm.id}`)).body;
    expect(d.transitions.map((x: Body) => x.kind)).toContain('shelve');
    const shelve = d.transitions.find((x: Body) => x.kind === 'shelve');
    expect(shelve).toMatchObject({ note: 'nuisance during maintenance' });
  });

  it('at expiry the alarm is back with its old ack state (test clock)', async () => {
    await tick(4 * 60_000);
    expect((await viewer.get(`/alarms/${alarm.id}`)).body.alarm.shelvedUntil).not.toBeNull();
    await tick(2 * 60_000);
    const d = (await viewer.get(`/alarms/${alarm.id}`)).body;
    expect(d.alarm.shelvedUntil).toBeNull();
    expect(d.alarm.ackState).toBe('active_acked');
    expect(d.transitions.map((x: Body) => x.kind)).toContain('unshelve');
    const c = await counts();
    expect(c.shelved).toBe(0);
    expect(c.high).toBeGreaterThanOrEqual(1);
  });

  it('an early unshelve works, is audited once, and a second one is a no-op', async () => {
    const r1 = await op.post(`/alarms/${alarm.id}/shelve`, { minutes: 60, note: 'again' });
    expect(r1.status).toBe(201);
    const shelved = await counts();
    expect(shelved.shelved).toBe(1);
    const un = await op.del(`/alarms/${alarm.id}/shelve`);
    expect(un.status).toBe(200);
    expect(un.body).toMatchObject({ id: alarm.id, shelvedUntil: null, ackState: 'active_acked' });
    const c = await counts();
    expect(c.shelved).toBe(0);
    expect(c.high).toBe(shelved.high + 1);
    const rows = await audit('alarm_unshelve', alarm.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].actor_name).toBe('u-operator');
    const again = await op.del(`/alarms/${alarm.id}/shelve`);
    expect(again.status).toBe(200);
    expect(await audit('alarm_unshelve', alarm.id)).toHaveLength(1);
  });

  it('a cleared and acknowledged alarm cannot be shelved (409)', async () => {
    relay.onMessage('snapshot', snapshot({ v_an: 230 }));
    await tick();
    const d = (await viewer.get(`/alarms/${alarm.id}`)).body.alarm;
    expect(d.ackState).toBe('normal');
    const r = await op.post(`/alarms/${alarm.id}/shelve`, { minutes: 30, note: 'late' });
    expect(r.status).toBe(409);
  });
  it('drops out and picks up while shelved: REST counts, SSE counts and topology agree, the shelf carries over', async () => {
    relay.onMessage('snapshot', snapshot({ v_an: 262 }));
    await tick();
    const first = (await viewer.get('/alarms?siteId=s1&kind=threshold')).body.items[0];
    expect(first.ackState).toBe('active_unacked');
    expect(
      (await op.post(`/alarms/${first.id}/shelve`, { minutes: 60, note: 'flapping' })).status,
    ).toBe(201);

    relay.onMessage('snapshot', snapshot({ v_an: 230 }));
    await tick();
    relay.onMessage('snapshot', snapshot({ v_an: 262 }));
    await tick();

    // a new episode: a new row, still shelved (ISA-18.2: the shelf lasts for its time)
    const all = (await viewer.get('/alarms?siteId=s1&kind=threshold&view=all&shelved=include')).body
      .items;
    const live = all.find((a: Body) => a.id !== first.id && a.shelvedUntil !== null);
    expect(live).toBeTruthy();
    expect(live.shelvedBy).toBe('u-operator');
    expect(live.shelveNote).toBe('flapping');

    const rest = await counts();
    const sse = host.engine.counts();
    expect({ high: rest.high, shelved: rest.shelved, unacked: rest.unacked }).toEqual({
      high: sse.high,
      shelved: sse.shelved,
      unacked: sse.unacked,
    });
    expect(rest.shelved).toBe(1);
    // topology counts the alarm only when it is not shelved
    const topo = JSON.stringify((await viewer.get('/topology?siteId=s1')).body);
    const topoAfterUnshelve = async () => {
      expect((await op.del(`/alarms/${live.id}/shelve`)).status).toBe(200);
      return JSON.stringify((await viewer.get('/topology?siteId=s1')).body);
    };
    const after = await topoAfterUnshelve();
    expect(after).not.toEqual(topo); // the unshelved alarm shows up on its device
    const c2 = await counts();
    expect(c2.shelved).toBe(0);
    expect({ high: c2.high }).toEqual({ high: host.engine.counts().high });
    expect(c2.high).toBe(rest.high + 1);
  });
  it('two parallel shelves with the same If-Match: one wins, one gets 409', async () => {
    const cur = (await viewer.get('/alarms?siteId=s1&kind=threshold')).body.items[0];
    const body = { minutes: 30, note: 'race' };
    const [a, b] = await Promise.all([
      op.post(`/alarms/${cur.id}/shelve`, body, cur.revision),
      eng.post(`/alarms/${cur.id}/shelve`, body, cur.revision),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await audit('alarm_shelve', cur.id)).toHaveLength(1);
  });
  it('a queue that does not store in time is 503, and the applied shelve is still audited (stored: false)', async () => {
    const cur = (await viewer.get('/alarms?siteId=s1&kind=threshold&shelved=include')).body
      .items[0];
    // The store takes a second shelve at the same instant for a repeat of the first and skips it, and the test clock
    // stands still: move it on from the shelve of the test before, whoever won that one.
    await tick();
    const real = host.flush.bind(host);
    host.storeWaitMs = 60;
    jest
      .spyOn(host, 'flush')
      .mockImplementation((ms) => (ms === 60 ? new Promise((r) => setTimeout(r, 90)) : real(ms)));
    try {
      const r = await op.post(`/alarms/${cur.id}/shelve`, { minutes: 30, note: 'slow queue' });
      expect(r.status).toBe(503);
    } finally {
      jest.restoreAllMocks();
      host.storeWaitMs = 15_000;
    }
    await host.flush();
    const rows = (await audit('alarm_shelve', cur.id)).filter(
      (x: Body) => x.detail.note === 'slow queue',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].detail.stored).toBe(false);
    expect((await viewer.get(`/alarms/${cur.id}`)).body.alarm.shelvedBy).toBe('u-operator');
    expect((await viewer.get(`/alarms/${cur.id}`)).body.alarm.shelveNote).toBe('slow queue');
  });
});
