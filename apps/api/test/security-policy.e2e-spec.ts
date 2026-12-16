import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { SystemSettingRepository } from '../src/app-db/system-setting.repositories';
import { hashToken } from '../src/auth/auth.service';
import { PasswordService } from '../src/auth/password.service';
import { runCli } from '../src/cli/run';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const CSRF = { [CSRF_HEADER]: CSRF_VALUE };
const PW_ADMIN = 'Admin-Start-Pass-9a1';
const PW_USER = 'Viewer-Start-Pass-7b2';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

/**
 * B4.4 (rev3 G7 and G8) on PostgreSQL: password policy (minimum length, deny list, last N passwords) on change, on an
 * admin reset and on create; account lockout from the settings; the per-IP throttle stored in app.login_attempt
 * (survives a restart) and the in-memory fallback when that table is gone. Each scenario uses its own client address
 * (X-Forwarded-For behind TRUST_PROXY) so the 20-failure limiter of one never touches another.
 */
describe('password policy and persistent login throttle e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let pg: Client;
  let users: UserRepository;
  let adminToken: string;
  const passwords = new PasswordService();
  let ipCounter = 0;
  const nextIp = () => `203.0.113.${++ipCounter}`;

  const start = async () => {
    const a = await createApp(
      {
        databaseUrl: fixture.dsn,
        host: '127.0.0.1',
        port: 0,
        allowRemote: false,
        auth: 'on',
        liveUrl: undefined,
        tlsOffload: true,
        trustProxy: ['loopback'],
      },
      false,
    );
    await a.init();
    await a.getHttpAdapter().getInstance().ready();
    return a;
  };

  const call = async (
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    opts: { token?: string; ip?: string; body?: unknown } = {},
  ) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...CSRF,
        ...(opts.token ? { cookie: `${SESSION_COOKIE}=${opts.token}` } : {}),
        ...(opts.ip ? { 'x-forwarded-for': opts.ip } : {}),
      },
      ...(opts.body === undefined ? {} : { payload: opts.body as object }),
    });
    return { res, status: res.statusCode, body: (res.body ? safeJson(res.body) : null) as Body };
  };
  const safeJson = (s: string): unknown => {
    try {
      return JSON.parse(s);
    } catch {
      return s;
    }
  };
  const login = (username: string, password: string, ip: string) =>
    call('POST', '/auth/login', { ip, body: { username, password } });
  const cookieOf = (res: { headers: Record<string, unknown> }): string => {
    const raw = ([] as string[]).concat((res.headers['set-cookie'] as string[]) ?? []);
    const hit = raw.find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    if (!hit) throw new Error('no session cookie');
    return hit.split(';')[0]!.slice(SESSION_COOKIE.length + 1);
  };
  const putSettings = (body: unknown) =>
    call('PUT', '/settings/security', { token: adminToken, body });
  const makeUser = async (username: string, role: 'viewer' | 'admin', password: string) =>
    users.create({
      username,
      displayName: username,
      role,
      passwordHash: await passwords.hash(password),
    });
  const changePassword = (token: string, currentPassword: string, newPassword: string) =>
    call('POST', '/auth/password', { token, body: { currentPassword, newPassword } });
  const health = async () => (await call('GET', '/health')).body;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn as string);
    app = await start();
    users = app.get(UserRepository);
    const admin = await makeUser('pp-admin', 'admin', PW_ADMIN);
    adminToken = randomBytes(32).toString('base64url');
    await app.get(SessionRepository).create({
      tokenHash: hashToken(adminToken),
      userId: admin.id,
      expiresAt: new Date(Date.now() + 3_600_000),
      ip: null,
      userAgent: null,
    });
    pg = new Client({ connectionString: fixture.dsn });
    await pg.connect();
  });
  afterAll(async () => {
    await pg?.end();
    await app?.close();
    await fixture?.drop();
  });

  it('the default length (10) and the deny list refuse a new password on change, with a clear message', async () => {
    await makeUser('pp-len', 'viewer', PW_USER);
    const ip = nextIp();
    const token = cookieOf((await login('pp-len', PW_USER, ip)).res);
    const short = await changePassword(token, PW_USER, 'Nine-Chr9'); // 9 characters
    expect(short.status).toBe(400);
    expect(short.body.message).toBe('Password must be at least 10 characters');
    const common = await changePassword(token, PW_USER, 'Password123');
    expect(common.status).toBe(400);
    expect(common.body.message).toMatch(/too common/);
    // a wrong current password still gets its own answer, whatever the new one is
    const bad = await changePassword(token, 'wrong-current-pass', 'Whatever-Long-Pass-1');
    expect(bad.body.message).toBe('Current password is incorrect');
    const ok = await changePassword(token, PW_USER, 'Fine-Long-Password-1');
    expect(ok.status).toBe(204);
  });

  it('refuses reuse of the last N passwords (N = setting) on change', async () => {
    expect((await putSettings({ password_history: 2 })).status).toBe(200);
    await makeUser('pp-hist', 'viewer', PW_USER);
    const ip = nextIp();
    let token = cookieOf((await login('pp-hist', PW_USER, ip)).res);
    const A = 'History-Pass-Alpha-1';
    const B = 'History-Pass-Bravo-2';
    const C = 'History-Pass-Charlie-3';
    let r = await changePassword(token, PW_USER, A);
    expect(r.status).toBe(204);
    token = cookieOf(r.res);
    r = await changePassword(token, A, B);
    expect(r.status).toBe(204);
    token = cookieOf(r.res);

    const reuseA = await changePassword(token, B, A);
    expect(reuseA.status).toBe(400);
    expect(reuseA.body.message).toMatch(/not among your last 2 passwords/);
    expect((await changePassword(token, B, B)).status).toBe(400); // the current one is the newest entry
    r = await changePassword(token, B, C);
    expect(r.status).toBe(204);
    token = cookieOf(r.res);
    // last 2 are now C and B: A is free again, B is not
    expect((await changePassword(token, C, B)).status).toBe(400);
    expect((await changePassword(token, C, A)).status).toBe(204);
    // the stored rows are hashes, never passwords
    const rows = (await pg.query('SELECT password_hash FROM app.password_history')).rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((x) => String(x.password_hash).startsWith('$argon2id$'))).toBe(true);
  });

  it('applies the length, the deny list and the history to an admin reset, and to create', async () => {
    expect((await putSettings({ password_min_length: 12, password_history: 2 })).status).toBe(200);
    const u = await makeUser('pp-reset', 'viewer', PW_USER);
    const reset = (password: string) =>
      call('POST', `/users/${u.id}/password`, { token: adminToken, body: { password } });

    const short = await reset('Eleven-Char'); // 11 characters
    expect(short.status).toBe(400);
    expect(short.body.message).toBe('Password must be at least 12 characters');
    expect((await reset('qwertyuiop123')).body.message).toMatch(/too common/);
    expect((await reset('Reset-Long-Pass-One')).status).toBe(204);
    const again = await reset('Reset-Long-Pass-One');
    expect(again.status).toBe(400);
    expect(again.body.message).toMatch(/last 2 passwords/);
    expect((await reset('Reset-Long-Pass-Two')).status).toBe(204);
    // the new password works for login
    expect((await login('pp-reset', 'Reset-Long-Pass-Two', nextIp())).status).toBe(200);

    const create = (password: string) =>
      call('POST', '/users', {
        token: adminToken,
        body: { username: 'pp-new', displayName: 'New', role: 'viewer', password },
      });
    expect((await create('Eleven-Char')).status).toBe(400);
    expect((await create('password12345')).status).toBe(400);
    expect((await create('Created-Long-Pass-1')).status).toBe(201);
    // the first password of a new user is remembered
    const created = await users.findByUsername('pp-new');
    const n = await pg.query(
      'SELECT count(*)::int AS n FROM app.password_history WHERE user_id = $1',
      [created!.id],
    );
    expect(n.rows[0].n).toBe(1);
  });

  it('policy refusals are audited with the reason code only, never the password', async () => {
    expect((await putSettings({ password_min_length: 12, password_history: 2 })).status).toBe(200);
    const u = await makeUser('pp-audit', 'viewer', PW_USER);
    const token = cookieOf((await login('pp-audit', PW_USER, nextIp())).res);
    const mark = (await pg.query('SELECT coalesce(max(id), 0)::int AS n FROM app.audit_event'))
      .rows[0].n;
    const SHORT = 'Short-Aud-1'; // 11 characters
    const COMMON = 'password12345';
    expect((await changePassword(token, PW_USER, SHORT)).status).toBe(400);
    expect(
      (
        await call('POST', `/users/${u.id}/password`, {
          token: adminToken,
          body: { password: COMMON },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('POST', '/users', {
          token: adminToken,
          body: { username: 'pp-aud-new', displayName: 'N', role: 'viewer', password: SHORT },
        })
      ).status,
    ).toBe(400);
    // reuse: the current password is the newest history entry
    expect((await changePassword(token, PW_USER, PW_USER)).status).toBe(400);

    const rows = (
      await pg.query(
        `SELECT actor_name, target_id, detail FROM app.audit_event
         WHERE action = 'password_policy_rejected' AND id > $1 ORDER BY id`,
        [mark],
      )
    ).rows;
    expect(rows.map((r) => r.detail)).toEqual([
      { reason: 'too_short' },
      { reason: 'too_common' },
      { reason: 'too_short' },
      { reason: 'reused' },
    ]);
    expect(rows[0].actor_name).toBe('pp-audit');
    expect(rows[0].target_id).toBe(u.id);
    expect(rows[1].actor_name).toBe('pp-admin');
    expect(rows[1].target_id).toBe(u.id);
    expect(rows[2].target_id).toBeNull();
    const all = JSON.stringify((await pg.query('SELECT * FROM app.audit_event')).rows);
    for (const secret of [SHORT, COMMON, PW_USER]) expect(all).not.toContain(secret);
  });

  describe('CLI', () => {
    let dir: string;
    let errs: string[];
    const io = (prompted: string[]) => ({
      out: () => undefined,
      err: (l: string) => errs.push(l),
      readPassword: async () => prompted.shift() ?? '',
    });
    const env = () => ({ DATABASE_URL: fixture.dsn });
    const cli = (args: string[], ...prompts: string[]) =>
      runCli(args, env(), io(prompts.length ? prompts : []));
    const historyCount = async (username: string) =>
      (
        await pg.query(
          `SELECT count(*)::int AS n FROM app.password_history h
           JOIN app.app_user u ON u.id = h.user_id WHERE u.username = $1`,
          [username],
        )
      ).rows[0].n as number;

    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), 'ems-cli-policy-'));
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    beforeEach(() => {
      errs = [];
    });

    it('add and set-password follow the current minimum, the deny list and the history', async () => {
      expect((await putSettings({ password_min_length: 12, password_history: 2 })).status).toBe(
        200,
      );
      // "Eleven-Char" has 11 characters: the CLI used to accept anything from 10
      const ELEVEN = 'Eleven-Char';
      expect(await cli(['users', 'add', 'pp-cli', '--role', 'viewer'], ELEVEN, ELEVEN)).toBe(1);
      expect(errs.join(' | ')).toBe('Password must be at least 12 characters');
      expect(
        await cli(['users', 'add', 'pp-cli', '--role', 'viewer'], 'password12345', 'password12345'),
      ).toBe(1);
      expect(errs.join(' | ')).toMatch(/too common/);
      expect(await users.findByUsername('pp-cli')).toBeNull();

      const ONE = 'Cli-Long-Pass-One';
      expect(await cli(['users', 'add', 'pp-cli', '--role', 'viewer'], ONE, ONE)).toBe(0);
      expect(await historyCount('pp-cli')).toBe(1);

      errs = [];
      expect(await cli(['users', 'set-password', 'pp-cli'], ONE, ONE)).toBe(1); // reuse
      expect(errs.join(' | ')).toMatch(/last 2 passwords/);
      expect(await cli(['users', 'set-password', 'pp-cli'], ELEVEN, ELEVEN)).toBe(1);
      const TWO = 'Cli-Long-Pass-Two';
      expect(await cli(['users', 'set-password', 'pp-cli'], TWO, TWO)).toBe(0);
      expect(await historyCount('pp-cli')).toBe(2);
      expect((await login('pp-cli', TWO, nextIp())).status).toBe(200);
      expect(errs.join(' | ')).not.toContain(ONE);
    });

    it('with the minimum at 8 the CLI accepts 8 characters', async () => {
      expect((await putSettings({ password_min_length: 8 })).status).toBe(200);
      expect(
        await cli(['users', 'add', 'pp-cli8', '--role', 'viewer'], 'Zx9!kQ-4', 'Zx9!kQ-4'),
      ).toBe(0);
    });
  });

  it('a new lockout threshold applies at once on save, and within 60 s when written behind the cache', async () => {
    expect((await putSettings({ lockout_threshold: 3, lockout_minutes: 5 })).status).toBe(200);
    const a = await makeUser('pp-lock-a', 'viewer', PW_USER);
    const ipA = nextIp();
    for (let i = 0; i < 3; i++) await login('pp-lock-a', 'bad-password-123', ipA);
    const lockedA = await users.findById(a.id);
    expect(lockedA!.failedCount).toBe(3);
    expect(lockedA!.lockedUntil!.getTime() - Date.now()).toBeGreaterThan(4 * 60_000); // 5 minutes, not the 15 default
    expect(lockedA!.lockedUntil!.getTime() - Date.now()).toBeLessThanOrEqual(5 * 60_000);
    expect((await login('pp-lock-a', PW_USER, ipA)).status).toBe(401); // locked, even for the right password

    // written straight to the table: the 60 s cache still holds 3 until it expires
    await app.get(SystemSettingRepository).put('lockout_threshold', { v: 6 }, null);
    const b = await makeUser('pp-lock-b', 'viewer', PW_USER);
    const ipB = nextIp();
    const realNow = Date.now.bind(Date);
    const skew = jest.spyOn(Date, 'now');
    try {
      skew.mockImplementation(() => realNow() + 61_000);
      for (let i = 0; i < 5; i++) await login('pp-lock-b', 'bad-password-123', ipB);
      expect((await users.findById(b.id))!.lockedUntil).toBeNull(); // 5 failures < the new 6
      await login('pp-lock-b', 'bad-password-123', ipB);
      expect((await users.findById(b.id))!.lockedUntil).not.toBeNull();
    } finally {
      skew.mockRestore();
    }
  });

  it('the per-IP throttle is stored and survives a restart', async () => {
    const ip = nextIp();
    expect((await health()).loginLimiter).toBe('db');
    for (let i = 0; i < 20; i++)
      expect((await login('nobody', 'wrong-password-123', ip)).status).toBe(401);
    const stored = await pg.query(
      'SELECT count(*)::int AS n FROM app.login_attempt WHERE key = $1',
      [ip],
    );
    expect(stored.rows[0].n).toBe(20);

    await app.close();
    app = await start(); // the restart: a fresh process memory
    users = app.get(UserRepository);

    const blocked = await login('nobody', 'wrong-password-123', ip);
    expect(blocked.status).toBe(401);
    expect(blocked.body.message).toMatch(/Too many/);
    expect(blocked.res.headers['retry-after']).toBe('900');
    // another address is not affected, and a successful login clears the stored count of its own address
    const ok = await login('pp-admin', PW_ADMIN, nextIp());
    expect(ok.status).toBe(200);
    expect((await health()).loginLimiter).toBe('db');
  });

  it('with login_attempt dropped, login still works under the in-memory limiter and /health says memory', async () => {
    await pg.query('DROP TABLE app.login_attempt');
    const ip = nextIp();
    // a good login is not refused because of the missing table
    expect((await login('pp-admin', PW_ADMIN, ip)).status).toBe(200);
    expect((await health()).loginLimiter).toBe('memory');
    // the limiter still enforces from memory: 20 failures block the address, other addresses are fine
    const bad = nextIp();
    for (let i = 0; i < 20; i++) await login('nobody', 'wrong-password-123', bad);
    const blocked = await login('nobody', 'wrong-password-123', bad);
    expect(blocked.body.message).toMatch(/Too many/);
    expect((await login('pp-admin', PW_ADMIN, nextIp())).status).toBe(200);
    // account lockout is stored with the user, so it holds as before
    const c = await makeUser('pp-lock-c', 'viewer', PW_USER);
    const ipC = nextIp();
    for (let i = 0; i < 6; i++) await login('pp-lock-c', 'bad-password-123', ipC);
    expect((await users.findById(c.id))!.lockedUntil).not.toBeNull();
    expect((await call('GET', '/health')).status).toBe(200);
  });

  it('with password_history dropped, a password change is refused (fail closed) and the old password still works', async () => {
    // renamed (not dropped) so the table, its index and its rows come back untouched
    await pg.query('ALTER TABLE app.password_history RENAME TO password_history_off');
    try {
      await makeUser('pp-nohist', 'viewer', PW_USER);
      const token = cookieOf((await login('pp-nohist', PW_USER, nextIp())).res);
      const r = await changePassword(token, PW_USER, 'No-History-Table-Pass-1');
      expect(r.status).toBe(503);
      expect(r.body.message).toMatch(/Could not check the password history/);
      expect((await login('pp-nohist', PW_USER, nextIp())).status).toBe(200);
      expect((await login('pp-nohist', 'No-History-Table-Pass-1', nextIp())).status).toBe(401);
      const audit = await pg.query(
        `SELECT detail FROM app.audit_event WHERE action = 'password_policy_rejected' ORDER BY id DESC LIMIT 1`,
      );
      expect(audit.rows[0]?.detail).toEqual({ reason: 'history_unavailable' });
    } finally {
      await pg.query('ALTER TABLE app.password_history_off RENAME TO password_history');
    }
  });
});
