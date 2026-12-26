import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  AuditPageSchema,
  CSRF_HEADER,
  CSRF_VALUE,
  SESSION_COOKIE,
  UserDtoSchema,
} from '@qtech-ems/contracts';
import { createApp } from '../src/app.factory';
import { AppDbService } from '../src/app-db/app-db.service';
import { AuditRepository, UserRepository } from '../src/app-db/app.repositories';
import { assertRemoteReady } from '../src/auth/startup';
import { PasswordService } from '../src/auth/password.service';
import { runCli } from '../src/cli/run';
import { AppConfig } from '../src/config';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const PW = 'Correct-Horse-Battery-1';
const NEW_PW = 'Another-Long-Passphrase-2';
const CSRF = { [CSRF_HEADER]: CSRF_VALUE };

describe('users admin, audit, CLI, TLS e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let users: UserRepository;
  let passwords: PasswordService;
  const cfg = (extra: Partial<AppConfig> = {}): AppConfig => ({
    databaseUrl: fixture.dsn,
    host: '127.0.0.1',
    port: 0,
    allowRemote: false,
    auth: 'on',
    liveUrl: undefined,
    ...extra,
  });

  const call = (
    method: string,
    url: string,
    opts: { cookie?: string; body?: unknown; csrf?: boolean } = {},
  ) =>
    app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      headers: {
        ...(opts.csrf === false ? {} : CSRF),
        ...(opts.cookie ? { cookie: `${SESSION_COOKIE}=${opts.cookie}` } : {}),
      },
      ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
    });

  const loginAs = async (username: string, password = PW) => {
    const res = await call('POST', '/auth/login', { body: { username, password } });
    const c = ([] as string[])
      .concat(res.headers['set-cookie'] as string[])
      .find((x) => x?.startsWith(`${SESSION_COOKIE}=`));
    return { res, token: c ? c.split(';')[0].slice(SESSION_COOKIE.length + 1) : '' };
  };

  const cookieOf = (res: { headers: Record<string, unknown> }): string => {
    const c = ([] as string[])
      .concat(res.headers['set-cookie'] as string[])
      .find((x) => x?.startsWith(`${SESSION_COOKIE}=`));
    if (!c) throw new Error('no session cookie');
    return c.split(';')[0].slice(SESSION_COOKIE.length + 1);
  };

  let adminId: string;
  let adminTok: string;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    app = await createApp(cfg(), false);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    users = app.get(UserRepository);
    passwords = app.get(PasswordService);
    const hash = await passwords.hash(PW);
    const admin = await users.create({
      username: 'root',
      displayName: 'Root',
      role: 'admin',
      passwordHash: hash,
    });
    adminId = admin.id;
    adminTok = (await loginAs('root')).token;
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  describe('users endpoints', () => {
    let opId: string;

    it('create validates input and never returns the hash', async () => {
      expect(
        (await call('POST', '/users', { cookie: adminTok, body: { username: 'x' } })).statusCode,
      ).toBe(400);
      const short = await call('POST', '/users', {
        cookie: adminTok,
        body: { username: 'olive', displayName: 'Olive', role: 'operator', password: 'short' },
      });
      expect(short.statusCode).toBe(400);
      expect(short.body).not.toContain('short');
      const res = await call('POST', '/users', {
        cookie: adminTok,
        body: { username: 'olive', displayName: 'Olive', role: 'operator', password: PW },
      });
      expect(res.statusCode).toBe(201);
      const dto = UserDtoSchema.parse(res.json());
      expect(JSON.stringify(res.json())).not.toMatch(/argon|hash|password"/i);
      opId = dto.id;
      expect(dto).toMatchObject({ username: 'olive', role: 'operator', disabled: false });
      const dup = await call('POST', '/users', {
        cookie: adminTok,
        body: { username: 'olive', displayName: 'O2', role: 'viewer', password: PW },
      });
      expect(dup.statusCode).toBe(409);
    });

    it('list returns users', async () => {
      const res = await call('GET', '/users', { cookie: adminTok });
      expect(res.statusCode).toBe(200);
      expect((res.json() as { username: string }[]).map((u) => u.username)).toEqual([
        'olive',
        'root',
      ]);
    });

    it('non-admins cannot use the admin endpoints', async () => {
      const { token } = await loginAs('olive');
      expect((await call('GET', '/users', { cookie: token })).statusCode).toBe(403);
      expect((await call('GET', '/audit', { cookie: token })).statusCode).toBe(403);
      expect((await call('GET', '/audit/export', { cookie: token })).statusCode).toBe(403);
      expect((await call('GET', '/audit/export')).statusCode).toBe(401);
    });

    it("role change and disable revoke the user's sessions", async () => {
      const { token } = await loginAs('olive');
      expect((await call('GET', '/auth/me', { cookie: token })).statusCode).toBe(200);
      const r = await call('PATCH', `/users/${opId}`, {
        cookie: adminTok,
        body: { role: 'engineer', roleWas: 'operator' },
      });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ role: 'engineer' });
      expect((await call('GET', '/auth/me', { cookie: token })).statusCode).toBe(401);

      const t2 = (await loginAs('olive')).token;
      expect((await call('GET', '/auth/me', { cookie: t2 })).json()).toMatchObject({
        user: { role: 'engineer' },
      });
      await call('PATCH', `/users/${opId}`, {
        cookie: adminTok,
        body: { disabled: true, disabledWas: false },
      });
      expect((await call('GET', '/auth/me', { cookie: t2 })).statusCode).toBe(401);
      expect((await loginAs('olive')).res.statusCode).toBe(401);
      await call('PATCH', `/users/${opId}`, {
        cookie: adminTok,
        body: { disabled: false, disabledWas: true },
      });
      expect((await loginAs('olive')).res.statusCode).toBe(200);
    });

    it('display name change keeps sessions; empty patch is 400; unknown id is 404', async () => {
      const { token } = await loginAs('olive');
      const r = await call('PATCH', `/users/${opId}`, {
        cookie: adminTok,
        body: { displayName: 'Olive O.' },
      });
      expect(r.json()).toMatchObject({ displayName: 'Olive O.' });
      expect((await call('GET', '/auth/me', { cookie: token })).statusCode).toBe(200);
      expect(
        (await call('PATCH', `/users/${opId}`, { cookie: adminTok, body: {} })).statusCode,
      ).toBe(400);
      expect(
        (
          await call('PATCH', '/users/00000000-0000-4000-8000-000000000000', {
            cookie: adminTok,
            body: { disabled: true, disabledWas: false },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await call('PATCH', '/users/not-a-uuid', {
            cookie: adminTok,
            body: { disabled: true, disabledWas: false },
          })
        ).statusCode,
      ).toBe(404);
    });

    it('cannot change your own role or disabled flag; one admin can demote another', async () => {
      for (const body of [
        { role: 'viewer', roleWas: 'admin' },
        { disabled: true, disabledWas: false },
      ]) {
        const self = await call('PATCH', `/users/${adminId}`, { cookie: adminTok, body });
        expect(self.statusCode).toBe(409);
      }
      await call('POST', '/users', {
        cookie: adminTok,
        body: { username: 'third', displayName: 'T', role: 'admin', password: PW },
      });
      const third = await users.findByUsername('third');
      const r = await call('PATCH', `/users/${third!.id}`, {
        cookie: adminTok,
        body: { role: 'viewer', roleWas: 'admin' },
      });
      expect(r.statusCode).toBe(200);
      expect((await users.findById(adminId))?.role).toBe('admin');
      await call('PATCH', `/users/${third!.id}`, {
        cookie: adminTok,
        body: { role: 'engineer', roleWas: 'viewer' },
      });
    });

    it('password reset clears the lockout and revokes sessions; old password stops working', async () => {
      const tok = (await loginAs('third')).token;
      for (let i = 0; i < 5; i++) await loginAs('third', 'wrong-password-' + i);
      expect((await loginAs('third')).res.statusCode).toBe(401); // locked
      const bad = await call('POST', `/users/${opId}/password`, {
        cookie: adminTok,
        body: { password: 'tiny' },
      });
      expect(bad.statusCode).toBe(400);
      const r = await call('POST', `/users/${(await users.findByUsername('third'))!.id}/password`, {
        cookie: adminTok,
        body: { password: NEW_PW },
      });
      expect(r.statusCode).toBe(204);
      expect((await call('GET', '/auth/me', { cookie: tok })).statusCode).toBe(401);
      expect((await loginAs('third')).res.statusCode).toBe(401); // old password
      expect((await loginAs('third', NEW_PW)).res.statusCode).toBe(200);
    });

    it('unlock clears a lockout', async () => {
      const u = await users.findByUsername('olive');
      for (let i = 0; i < 5; i++) await loginAs('olive', 'wrong-password-' + i);
      expect((await loginAs('olive')).res.statusCode).toBe(401);
      const r = await call('PATCH', `/users/${u!.id}`, {
        cookie: adminTok,
        body: { unlock: true },
      });
      expect(r.statusCode).toBe(200);
      expect((await loginAs('olive')).res.statusCode).toBe(200);
    });

    it('DELETE /users/:id/sessions revokes every session', async () => {
      const u = await users.findByUsername('olive');
      const a = (await loginAs('olive')).token;
      const b = (await loginAs('olive')).token;
      const r = await call('DELETE', `/users/${u!.id}/sessions`, { cookie: adminTok });
      expect(r.statusCode).toBe(200);
      expect((r.json() as { revoked: number }).revoked).toBeGreaterThanOrEqual(2);
      expect((await call('GET', '/auth/me', { cookie: a })).statusCode).toBe(401);
      expect((await call('GET', '/auth/me', { cookie: b })).statusCode).toBe(401);
    });

    it('self-service password change revokes every session and issues a fresh cookie', async () => {
      const a = (await loginAs('olive')).token;
      const b = (await loginAs('olive')).token;
      const wrong = await call('POST', '/auth/password', {
        cookie: a,
        body: { currentPassword: 'nope-nope-nope', newPassword: NEW_PW },
      });
      expect(wrong.statusCode).toBe(400);
      const ok = await call('POST', '/auth/password', {
        cookie: a,
        body: { currentPassword: PW, newPassword: NEW_PW },
      });
      expect(ok.statusCode).toBe(204);
      const fresh = cookieOf(ok);
      expect(fresh).not.toBe(a); // rotation: the pre-change token is dead
      expect((await call('GET', '/auth/me', { cookie: a })).statusCode).toBe(401);
      expect((await call('GET', '/auth/me', { cookie: b })).statusCode).toBe(401);
      expect((await call('GET', '/auth/me', { cookie: fresh })).statusCode).toBe(200);
      expect((await loginAs('olive', NEW_PW)).res.statusCode).toBe(200);
    });

    it('a stolen session cannot brute-force the current password through /auth/password', async () => {
      await users.create({
        username: 'guessed',
        displayName: 'Guessed',
        role: 'viewer',
        passwordHash: await passwords.hash(PW),
      });
      const tok = (await loginAs('guessed')).token;
      for (let i = 0; i < 5; i++) {
        const r = await call('POST', '/auth/password', {
          cookie: tok,
          body: { currentPassword: `wrong-guess-${i}`, newPassword: NEW_PW },
        });
        expect(r.statusCode).toBe(400);
      }
      // Locked now: even the right current password is refused.
      const right = await call('POST', '/auth/password', {
        cookie: tok,
        body: { currentPassword: PW, newPassword: NEW_PW },
      });
      expect(right.statusCode).toBe(400);
      expect((await users.findByUsername('guessed'))?.lockedUntil).not.toBeNull();
    });

    it('parallel wrong guesses still trip the lockout (atomic counter)', async () => {
      await users.create({
        username: 'burst',
        displayName: 'Burst',
        role: 'viewer',
        passwordHash: await passwords.hash(PW),
      });
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, i) => loginAs('burst', `wrong-burst-${i}`)),
      );
      expect(results.every((r) => r.res.statusCode === 401)).toBe(true);
      const u = await users.findByUsername('burst');
      expect(u?.failedCount).toBeGreaterThanOrEqual(5); // later arrivals see the lock and stop counting
      expect(u?.lockedUntil).not.toBeNull();
      expect((await loginAs('burst')).res.statusCode).toBe(401); // right password, still locked
    });
  });

  describe('audit', () => {
    it('records auth and admin events without secrets', async () => {
      await loginAs('nobody-by-this-name', PW); // unknown user: typed name is not stored
      const res = await call('GET', '/audit?limit=500', { cookie: adminTok });
      expect(res.statusCode).toBe(200);
      const page = AuditPageSchema.parse(res.json());
      const actions = new Set(page.events.map((e) => e.action));
      for (const a of [
        'login_ok',
        'login_fail',
        'login_locked',
        'user_create',
        'user_update',
        'user_password_reset',
        'user_sessions_revoke',
        'password_change',
      ]) {
        expect(actions).toContain(a);
      }
      const text = JSON.stringify(page);
      expect(text).not.toContain(PW);
      expect(text).not.toContain(NEW_PW);
      expect(text).not.toContain('nobody-by-this-name');
      expect(text).not.toMatch(/\$argon2/);
      const create = page.events.find((e) => e.action === 'user_create');
      expect(create).toMatchObject({ actorName: 'root', targetType: 'user' });
      expect(create?.ip).toBeTruthy();
    });

    /**
     * True when line `a` comes after line `b` in the list: (time, id), newest first. A line written inside a
     * transaction carries the time the transaction started, so the larger id can have the earlier time. Asked of
     * the database, which keeps the time to the microsecond.
     */
    const isOlder = async (a: string, b: string): Promise<boolean> => {
      const [row] = await app.get(AppDbService).query<{ older: boolean }>(
        `SELECT (a.time, a.id) < (b.time, b.id) AS older FROM audit_event a, audit_event b
          WHERE a.id = $1::bigint AND b.id = $2::bigint`,
        [a, b],
      );
      return row.older;
    };

    it('pages newest first with before/nextBefore and validates parameters', async () => {
      const p1 = AuditPageSchema.parse(
        (await call('GET', '/audit?limit=3', { cookie: adminTok })).json(),
      );
      expect(p1.events).toHaveLength(3);
      expect(p1.nextBefore).toBe(p1.events[2].id);
      const p2 = AuditPageSchema.parse(
        (await call('GET', `/audit?limit=3&before=${p1.nextBefore}`, { cookie: adminTok })).json(),
      );
      expect(await isOlder(p2.events[0].id, p1.events[2].id)).toBe(true);

      // two lines where the larger id has the earlier time, a page at a time: each once, the newer time first
      for (let i = 0; i < 2; i++)
        await app.get(AuditRepository).record({
          action: 'login_fail',
          actorId: null,
          actorName: 'paging',
          targetType: null,
          targetId: null,
          ip: null,
        });
      const db = app.get(AppDbService);
      const [first, second] = await db.query<{ id: string }>(
        `SELECT id::text AS id FROM audit_event WHERE actor_name = 'paging' ORDER BY audit_event.id`,
      );
      await db.execute(
        `UPDATE audit_event SET time = now() - interval '2 minutes' WHERE id = $1::bigint`,
        [second.id],
      );
      await db.execute(
        `UPDATE audit_event SET time = now() - interval '1 minute' WHERE id = $1::bigint`,
        [first.id],
      );
      const seen: string[] = [];
      let before = '';
      for (let i = 0; i < 3; i++) {
        const page = AuditPageSchema.parse(
          (await call('GET', `/audit?actor=paging&limit=1${before}`, { cookie: adminTok })).json(),
        );
        seen.push(...page.events.map((e) => e.id));
        if (!page.nextBefore) break;
        before = `&before=${page.nextBefore}`;
      }
      expect(Number(second.id)).toBeGreaterThan(Number(first.id));
      expect(seen).toEqual([first.id, second.id]);
      expect((await call('GET', '/audit?limit=0', { cookie: adminTok })).statusCode).toBe(400);
      expect((await call('GET', '/audit?before=abc', { cookie: adminTok })).statusCode).toBe(400);
    });

    it('filters by action, actor, target, period and keeps keyset stable', async () => {
      const get = async (qs: string) =>
        AuditPageSchema.parse((await call('GET', `/audit?${qs}`, { cookie: adminTok })).json());
      const byAction = await get('action=user_create&limit=500');
      expect(byAction.events.length).toBeGreaterThan(0);
      expect(new Set(byAction.events.map((e) => e.action))).toEqual(new Set(['user_create']));
      const two = await get('action=user_create&action=login_ok&limit=500');
      expect(new Set(two.events.map((e) => e.action))).toEqual(
        new Set(['user_create', 'login_ok']),
      );
      const csv = await get('action=user_create,login_ok&limit=500');
      expect(csv.events).toHaveLength(two.events.length);
      const byActor = await get('actor=root&limit=500');
      expect(byActor.events.length).toBeGreaterThan(0);
      expect(byActor.events.every((e) => e.actorName === 'root')).toBe(true);
      const byTarget = await get('targetType=user&limit=500');
      expect(byTarget.events.every((e) => e.targetType === 'user')).toBe(true);
      const one = byTarget.events[0];
      const byId = await get(`targetType=user&targetId=${one.targetId}&limit=500`);
      expect(byId.events.every((e) => e.targetId === one.targetId)).toBe(true);
      const future = encodeURIComponent(new Date(Date.now() + 3_600_000).toISOString());
      expect((await get(`from=${future}`)).events).toEqual([]);
      expect((await get(`to=${encodeURIComponent('2000-01-01T00:00:00Z')}`)).events).toEqual([]);
      const p1 = await get('limit=1');
      expect(p1.events).toHaveLength(1);
      const p2 = await get(`limit=1&before=${p1.nextBefore}`);
      expect(await isOlder(p2.events[0].id, p1.events[0].id)).toBe(true);
      for (const bad of [
        'from=x',
        'to=2026-01-01',
        'limit=501',
        `from=${future}&to=${encodeURIComponent('2020-01-01T00:00:00Z')}`,
      ]) {
        expect((await call('GET', `/audit?${bad}`, { cookie: adminTok })).statusCode).toBe(400);
      }
    });

    it('exports CSV with headers, injection prefix, an audit row and honours filters', async () => {
      await call('POST', '/users', {
        cookie: adminTok,
        body: { username: 'csvtest', displayName: '=HYPERLINK("x")', role: 'viewer', password: PW },
      });
      const res = await call('GET', '/audit/export?action=user_create&actor=root', {
        cookie: adminTok,
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(String(res.headers['content-disposition'])).toMatch(
        /^attachment; filename="audit-\d{8}\.csv"$/,
      );
      const lines = res.body
        .replace(/^\uFEFF/, '')
        .trimEnd()
        .split('\r\n');
      expect(lines[0]).toBe(
        'id,time_utc,time_pkt,actor,action,action_label,target_type,target_id,ip,detail',
      );
      expect(lines.length).toBeGreaterThan(1);
      for (const l of lines.slice(1)) expect(l).toContain(',user_create,User created,');
      expect(lines.some((l) => l.endsWith('+05:00') || l.includes('+05:00,'))).toBe(true);
      // no cell may begin with a formula character
      expect(res.body).not.toMatch(/(^|,|\r\n)[=+@]/);
      const log = AuditPageSchema.parse(
        (await call('GET', '/audit?action=audit_export&limit=5', { cookie: adminTok })).json(),
      );
      expect(log.events[0]).toMatchObject({ action: 'audit_export', actorName: 'root' });
      expect(log.events[0].detail).toMatchObject({ actions: ['user_create'], actor: 'root' });
      expect(
        (await call('GET', '/audit/export?limit=0&from=bad', { cookie: adminTok })).statusCode,
      ).toBe(400);
    });
  });

  describe('bootstrap CLI', () => {
    let dir: string;
    let out: string[];
    let errs: string[];
    const io = (prompted: string[] = []) => ({
      out: (l: string) => out.push(l),
      err: (l: string) => errs.push(l),
      readPassword: async () => prompted.shift() ?? '',
    });
    const env = (extra: Record<string, string> = {}) => ({ DATABASE_URL: fixture.dsn, ...extra });

    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), 'ems-cli-'));
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    beforeEach(() => {
      out = [];
      errs = [];
    });

    it('add reads the password from EMS_ADMIN_PASSWORD_FILE and the user can log in', async () => {
      const file = join(dir, 'pw.txt');
      writeFileSync(file, `${PW}\n`);
      const code = await runCli(
        ['users', 'add', 'cli-admin', '--role', 'admin', '--display-name', 'CLI Admin'],
        env({ EMS_ADMIN_PASSWORD_FILE: file }),
        io(),
      );
      expect(code).toBe(0);
      expect(out.join('\n')).toContain('created user "cli-admin"');
      expect((await loginAs('cli-admin')).res.statusCode).toBe(200);
      expect((await users.findByUsername('cli-admin'))?.displayName).toBe('CLI Admin');
      expect([...out, ...errs].join('\n')).not.toContain(PW);
    });

    it('add via the interactive prompt (with confirmation)', async () => {
      expect(
        await runCli(['users', 'add', 'cli-prompt', '--role', 'viewer'], env(), io([PW, PW])),
      ).toBe(0);
      expect(
        await runCli(['users', 'add', 'cli-mismatch', '--role', 'viewer'], env(), io([PW, NEW_PW])),
      ).toBe(1);
      expect(errs.join('\n')).toContain('do not match');
    });

    it('refuses passwords on argv, bad roles, short passwords and duplicates', async () => {
      expect(
        await runCli(['users', 'add', 'xxx1', '--role', 'admin', '--password', PW], env(), io()),
      ).toBe(2);
      expect(errs.join('\n')).not.toContain(PW);
      expect(await runCli(['users', 'add', 'xxx2', '--role', 'god'], env(), io([PW, PW]))).toBe(2);
      expect(
        await runCli(['users', 'add', 'xxx3', '--role', 'admin'], env(), io(['short', 'short'])),
      ).toBe(1);
      expect(await runCli(['users', 'add', 'root', '--role', 'admin'], env(), io([PW, PW]))).toBe(
        1,
      );
      expect(errs.join('\n')).toContain('already exists');
      expect(await runCli(['users', 'add', 'xxx4'], {}, io())).toBe(2);
    });

    it('list, set-password (revokes sessions) and unlock', async () => {
      expect(await runCli(['users', 'list'], env(), io())).toBe(0);
      expect(out.join('\n')).toMatch(/cli-admin\tadmin\tactive/);
      const tok = (await loginAs('cli-admin')).token;
      expect(
        await runCli(['users', 'set-password', 'cli-admin'], env(), io([NEW_PW, NEW_PW])),
      ).toBe(0);
      expect((await call('GET', '/auth/me', { cookie: tok })).statusCode).toBe(401);
      expect((await loginAs('cli-admin', NEW_PW)).res.statusCode).toBe(200);
      expect(await runCli(['users', 'unlock', 'cli-admin'], env(), io())).toBe(0);
      expect(await runCli(['users', 'unlock', 'ghost'], env(), io())).toBe(1);
    });

    it('CLI changes are audited (without the password)', async () => {
      const res = await call('GET', '/audit?limit=500', { cookie: adminTok });
      const page = AuditPageSchema.parse(res.json());
      const cli = page.events.filter((e) => e.actorName?.startsWith('cli:'));
      const actions = new Set(cli.map((e) => e.action));
      expect(actions).toContain('user_create');
      expect(actions).toContain('user_password_reset');
      expect(actions).toContain('user_update');
      expect(JSON.stringify(page)).not.toContain(PW);
    });

    it('rejects an over-long display name', async () => {
      expect(
        await runCli(
          ['users', 'add', 'long-name', '--role', 'viewer', '--display-name', 'x'.repeat(101)],
          env(),
          io([PW, PW]),
        ),
      ).toBe(2);
    });

    it('hierarchy import validates, saves, audits and replaces', async () => {
      const node = (id: string, parentId: string | null, kind: string, extra = {}) => ({
        id,
        parentId,
        kind,
        name: id,
        ...extra,
      });
      const file = join(dir, 'h.json');
      writeFileSync(
        file,
        JSON.stringify({
          siteId: 'ignored',
          nodes: [
            node('plant', null, 'site'),
            node('m1', 'plant', 'meter', { deviceId: 'mtr-10' }),
          ],
        }),
      );
      expect(await runCli(['hierarchy', 'import', file, '--site', 's1'], env(), io())).toBe(0);
      expect(out.join(' ')).toContain('imported 2 nodes into site "s1" (revision 1)');
      // Re-importing the same document is a no-op revision-wise but still succeeds.
      expect(await runCli(['hierarchy', 'import', file, '--site', 's1'], env(), io())).toBe(0);
      // A stale explicit revision conflicts.
      expect(
        await runCli(['hierarchy', 'import', file, '--site', 's1', '--revision', '0'], env(), io()),
      ).toBe(1);
      expect(errs.join(' ')).toContain('changed by someone else');
      // Rule violations are reported, nothing is saved.
      writeFileSync(
        file,
        JSON.stringify({
          nodes: [node('plant', null, 'site'), node('m1', 'plant', 'meter', { deviceId: 'nope' })],
        }),
      );
      errs.length = 0;
      expect(await runCli(['hierarchy', 'import', file, '--site', 's1'], env(), io())).toBe(1);
      expect(errs.join(' ')).toContain('invalid');
      expect(await runCli(['hierarchy', 'import', file, '--site', 'zz'], env(), io())).toBe(1);
      expect(await runCli(['hierarchy', 'import', file], env(), io())).toBe(2);
    });

    it('settings set stores the emission factor as {"v": n} and rejects bad input', async () => {
      expect(
        await runCli(['settings', 'set', '--site', 's1', '--emission-factor', '0.45'], env(), io()),
      ).toBe(0);
      expect(out.join(' ')).toContain('emission factor 0.45 kgCO2e/kWh');
      expect(
        await runCli(['settings', 'set', '--site', 's1', '--emission-factor', '-1'], env(), io()),
      ).toBe(2);
      expect(await runCli(['settings', 'set', '--site', 's1'], env(), io())).toBe(2);
      expect(
        await runCli(['settings', 'set', '--site', 'zz', '--emission-factor', '0.4'], env(), io()),
      ).toBe(1);
    });

    it('prints usage for unknown commands', async () => {
      expect(await runCli(['nope'], env(), io())).toBe(2);
      expect(errs.join('\n')).toContain('users add');
    });
  });

  describe('remote start guard', () => {
    it('API_ALLOW_REMOTE=1 needs AUTH=on and an active admin', async () => {
      await expect(assertRemoteReady(app, cfg())).resolves.toBeUndefined(); // not remote: no check
      await expect(
        assertRemoteReady(app, cfg({ allowRemote: true, tlsOffload: true })),
      ).resolves.toBeUndefined(); // root exists
      await expect(
        assertRemoteReady(app, cfg({ allowRemote: true, tlsOffload: true, auth: 'off' })),
      ).rejects.toThrow(/AUTH=on/);

      const f2 = await createFixture(adminDsn);
      const empty = await createApp(
        { ...cfg({ allowRemote: true, tlsOffload: true }), databaseUrl: f2.dsn },
        false,
      );
      try {
        await empty.init();
        await expect(
          assertRemoteReady(empty, {
            ...cfg({ allowRemote: true, tlsOffload: true }),
            databaseUrl: f2.dsn,
          }),
        ).rejects.toThrow(/at least one active admin/);
      } finally {
        await empty.close();
        await f2.drop();
      }
    });
  });

  describe('TLS', () => {
    let dir: string;
    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), 'ems-tls-'));
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it('TLS_OFFLOAD marks the session cookie Secure', async () => {
      const a = await createApp(cfg({ tlsOffload: true }), false);
      await a.init();
      await a.getHttpAdapter().getInstance().ready();
      try {
        const res = await a.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          headers: CSRF,
          payload: { username: 'root', password: PW },
        });
        expect(res.statusCode).toBe(200);
        expect(String(([] as string[]).concat(res.headers['set-cookie'] as string[])[0])).toMatch(
          /; Secure/i,
        );
      } finally {
        await a.close();
      }
    });

    it('serves HTTPS from certificate files (Secure cookie, TLS 1.2+)', async () => {
      const key = join(dir, 'key.pem');
      const cert = join(dir, 'cert.pem');
      const gen = spawnSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          key,
          '-out',
          cert,
          '-days',
          '1',
          '-subj',
          '/CN=localhost',
        ],
        { encoding: 'utf8' },
      );
      if (gen.status !== 0) throw new Error(`openssl failed: ${gen.stderr || gen.error}`);
      const a = await createApp(cfg({ tlsCertFile: cert, tlsKeyFile: key }), false);
      await a.listen(0, '127.0.0.1');
      try {
        const port = (a.getHttpServer().address() as AddressInfo).port;
        const r = await new Promise<{ status: number; cookie: string; proto: string }>(
          (resolve, reject) => {
            const body = JSON.stringify({ username: 'root', password: PW });
            const req = httpsRequest(
              {
                host: '127.0.0.1',
                port,
                path: '/api/v1/auth/login',
                method: 'POST',
                rejectUnauthorized: false,
                headers: {
                  'content-type': 'application/json',
                  [CSRF_HEADER]: CSRF_VALUE,
                  'content-length': Buffer.byteLength(body),
                },
              },
              (res) => {
                const proto = (res.socket as unknown as { getProtocol(): string }).getProtocol();
                res.resume();
                res.on('end', () =>
                  resolve({
                    status: res.statusCode ?? 0,
                    cookie: String(res.headers['set-cookie']?.[0]),
                    proto,
                  }),
                );
              },
            );
            req.on('error', reject);
            req.end(body);
          },
        );
        expect(r.status).toBe(200);
        expect(r.cookie).toMatch(/; Secure/i);
        expect(['TLSv1.2', 'TLSv1.3']).toContain(r.proto);
      } finally {
        await a.close();
      }
    });
  });
});
