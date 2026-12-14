import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, ROLES, Role, SESSION_COOKIE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { SystemSettingRepository } from '../src/app-db/system-setting.repositories';
import { hashToken } from '../src/auth/auth.service';
import { LiveRelayService } from '../src/live/live-relay.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const CSRF = { [CSRF_HEADER]: CSRF_VALUE };
const MIN = 60_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

/** B4.3a: GET/PUT /settings/security and the idle timeout that follows `session_idle_minutes`. */
describe('security settings API e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let relay: LiveRelayService;
  let pg: Client;
  const tokens = new Map<string, string>();

  const call = async (who: string, method: 'GET' | 'PUT', url: string, payload?: unknown) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: { ...CSRF, cookie: `${SESSION_COOKIE}=${tokens.get(who)}` },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : null) as Body };
  };
  const admin = {
    get: () => call('u-admin', 'GET', '/settings/security'),
    put: (b: unknown) => call('u-admin', 'PUT', '/settings/security', b),
  };
  const me = (who: string) => call(who, 'GET', '/auth/me');

  /** Moves the clock the API reads (`Date.now`) forward. */
  let skew = 0;
  const realNow = Date.now.bind(Date);
  const audits = async () =>
    (
      await pg.query(
        `SELECT actor_name, detail FROM app.audit_event WHERE action = 'security_settings_update' ORDER BY id`,
      )
    ).rows;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn as string);
    // env idle limit 120 min: the settings may not go above it
    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'on',
      liveUrl: undefined,
      sessionIdleMs: 120 * MIN,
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
        expiresAt: new Date(realNow() + 24 * 60 * MIN),
        ip: null,
        userAgent: null,
      });
      tokens.set(`u-${role}`, token);
    }
    relay = app.get(LiveRelayService);
    pg = new Client({ connectionString: fixture.dsn });
    await pg.connect();
  });

  afterEach(() => {
    skew = 0;
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await pg?.end();
    await app?.close();
    await fixture?.drop();
  });

  it('only an admin may read or write; everyone else gets 403', async () => {
    for (const who of ['u-viewer', 'u-operator', 'u-engineer']) {
      expect((await call(who, 'GET', '/settings/security')).status).toBe(403);
      expect((await call(who, 'PUT', '/settings/security', { password_history: 3 })).status).toBe(
        403,
      );
    }
    expect((await admin.get()).status).toBe(200);
  });

  it('GET returns the defaults, the bounds and the env idle limit', async () => {
    const r = await admin.get();
    expect(r.body.values).toEqual({
      session_idle_minutes: null,
      password_min_length: 10,
      password_history: 0,
      lockout_threshold: 5,
      lockout_minutes: 15,
      alarm_retention_days: 730,
      audit_retention_days: null,
      report_retention_days: 90,
      incident_window_s: 10,
      incident_quiet_s: 60,
    });
    expect(r.body.sessionIdleEnvMaxMinutes).toBe(120);
    expect(r.body.bounds.password_min_length).toEqual({ min: 8, max: 128, nullable: false });
    expect(r.body.bounds.audit_retention_days).toMatchObject({ min: 30, nullable: true });
    expect(r.body.bounds.report_retention_days).toMatchObject({ min: 1, nullable: false });
  });

  it('an out-of-range value is 400 and names the bounds; nothing is stored', async () => {
    const low = await admin.put({ password_min_length: 7 });
    expect(low.status).toBe(400);
    expect(low.body.message).toMatch(/password_min_length/);
    expect(low.body.message).toMatch(/between 8 and 128/);
    expect((await admin.put({ lockout_threshold: 51 })).status).toBe(400);
    expect((await admin.put({ password_history: 1.5 })).status).toBe(400);
    expect((await admin.put({ incident_window_s: 0 })).status).toBe(400);
    expect((await admin.put({ alarm_retention_days: null })).status).toBe(400);
    expect((await admin.put({ unknown_key: 1 })).status).toBe(400);
    expect((await admin.put({})).status).toBe(400);
    // one bad key refuses the whole save
    expect((await admin.put({ password_history: 5, lockout_minutes: 0 })).status).toBe(400);
    expect((await admin.get()).body.values.password_history).toBe(0);
    expect(await audits()).toHaveLength(0);
  });

  it('report retention: an admin sets 30 and GET returns 30; the reports list uses it', async () => {
    expect((await admin.put({ report_retention_days: 30 })).status).toBe(200);
    expect((await admin.get()).body.values.report_retention_days).toBe(30);
    const t = await call('u-admin', 'GET', '/reports/templates');
    expect(t.status).toBe(200);
    expect(t.body[0].retentionDays).toBe(30);
    expect((await admin.put({ report_retention_days: 0 })).status).toBe(400);
  });

  it('audit retention below 30 is 400 with the bounds; 30 and null are accepted', async () => {
    const r = await admin.put({ audit_retention_days: 29 });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/audit_retention_days/);
    expect(r.body.message).toMatch(/between 30 and 36500/);
    expect((await admin.get()).body.values.audit_retention_days).toBeNull();
    expect((await admin.put({ audit_retention_days: 30 })).status).toBe(200);
    expect((await admin.put({ audit_retention_days: null })).status).toBe(200);
  });

  it('a stored audit value below the minimum reads as keep-forever', async () => {
    await app
      .get(SystemSettingRepository)
      .putMany([{ key: 'audit_retention_days', value: { v: 10 } }], null);
    // the 60 s read cache holds the old value: move the clock past it
    jest.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
    skew = 2 * MIN;
    expect((await admin.get()).body.values.audit_retention_days).toBeNull();
  });

  it('a value above the env idle limit is 400', async () => {
    const r = await admin.put({ session_idle_minutes: 121 });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/session_idle_minutes/);
    expect(r.body.message).toMatch(/at most 120/);
    expect((await admin.put({ session_idle_minutes: 4 })).status).toBe(400);
    expect((await admin.put({ session_idle_minutes: 120 })).status).toBe(200);
    expect((await admin.put({ session_idle_minutes: null })).status).toBe(200);
  });

  it('a save writes security_settings_update with old and new values, once per save', async () => {
    const before = (await audits()).length;
    const r = await admin.put({
      password_history: 4,
      audit_retention_days: 365,
      lockout_minutes: 15,
    });
    expect(r.status).toBe(200);
    expect(r.body.values).toMatchObject({
      password_history: 4,
      audit_retention_days: 365,
      lockout_minutes: 15,
    });
    const rows = await audits();
    expect(rows).toHaveLength(before + 1);
    const last = rows[rows.length - 1];
    expect(last.actor_name).toBe('u-admin');
    // lockout_minutes did not change: it is not in the entry
    expect(last.detail).toEqual({
      changes: {
        password_history: { old: 0, new: 4 },
        audit_retention_days: { old: null, new: 365 },
      },
    });
    expect((await admin.get()).body.values).toMatchObject({ password_history: 4 });
    // saving the same values again changes nothing and writes nothing
    expect((await admin.put({ password_history: 4 })).status).toBe(200);
    expect(await audits()).toHaveLength(before + 1);
  });

  it('a failure on the 3rd key stores nothing and writes no audit entry', async () => {
    const before = (await admin.get()).body.values;
    const auditsBefore = (await audits()).length;
    const repo = app.get(SystemSettingRepository);
    const real = repo.putMany.bind(repo);
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    // the 3rd row cannot be serialised: the first two have been written inside the transaction by then
    jest.spyOn(repo, 'putMany').mockImplementation((entries, actor) => {
      const e = entries.map((x, i) => (i === 2 ? { ...x, value: circular } : x));
      return real(e, actor);
    });
    const r = await admin.put({ password_history: 7, lockout_threshold: 9, lockout_minutes: 30 });
    expect(r.status).toBe(500);
    jest.restoreAllMocks();
    expect((await admin.get()).body.values).toEqual(before);
    expect(await audits()).toHaveLength(auditsBefore);
  });

  it('idle at 15 min: a session idle for 16 min is refused and its SSE stream ends on revalidation', async () => {
    // without the setting the env limit (120 min) applies: still valid after 16 min
    jest.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
    skew = 16 * MIN;
    expect((await me('u-viewer')).status).toBe(200);
    skew = 0;

    expect((await admin.put({ session_idle_minutes: 15 })).status).toBe(200);
    const hash = hashToken(tokens.get('u-operator')!);
    let closed = false;
    relay.subscribe({ send: () => true, sessionHash: hash, close: () => (closed = true) });
    await relay.revalidateSessions();
    expect(closed).toBe(false); // not idle yet

    skew = 16 * MIN; // test clock
    await relay.revalidateSessions();
    expect(closed).toBe(true);
    expect((await me('u-operator')).status).toBe(401);
    expect(relay.revalidateIntervalMs).toBeLessThanOrEqual(60_000);
  });

  it('a new session lasts the setting, not the env limit', async () => {
    expect((await admin.put({ session_idle_minutes: 30 })).status).toBe(200);
    const users = app.get(UserRepository);
    const u = (await users.list()).find((x) => x.username === 'u-viewer')!;
    const sessions = app.get(SessionRepository);
    await sessions.deleteForUser(u.id);
    const token = randomBytes(32).toString('base64url');
    const s = await sessions.create({
      tokenHash: hashToken(token),
      userId: u.id,
      expiresAt: new Date(realNow() + 120 * MIN),
      ip: null,
      userAgent: null,
    });
    expect(s.id).toBeTruthy();
    // 31 min later the 30 min setting has run out although the row says otherwise
    jest.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
    skew = 31 * MIN;
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { ...CSRF, cookie: `${SESSION_COOKIE}=${token}` },
    });
    expect(res.statusCode).toBe(401);
  });
});
