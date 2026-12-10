import { randomBytes } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { LoggerService } from '@nestjs/common';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  CSRF_HEADER,
  CSRF_VALUE,
  MeResponseSchema,
  PERMISSIONS,
  ROLES,
  ROUTE_ACCESS,
  Role,
  SESSION_COOKIE,
  SessionListSchema,
  minimumRoleFor,
  permissionsForRole,
  roleAtLeast,
} from '@qtech-ems/contracts';
import { createApp } from '../src/app.factory';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { MAX_FAILURES, hashToken } from '../src/auth/auth.service';
import { PasswordService } from '../src/auth/password.service';
import { LiveRelayService, SESSION_REVALIDATE_MS } from '../src/live/live-relay.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const PASSWORD = 'S3ntinel-Pass-9f2c1a7b'; // sentinel: must never reach a log line
const CSRF = { [CSRF_HEADER]: CSRF_VALUE };

class CaptureLogger implements LoggerService {
  readonly lines: string[] = [];
  private add(...args: unknown[]) {
    this.lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  }
  log = this.add.bind(this);
  error = this.add.bind(this);
  warn = this.add.bind(this);
  debug = this.add.bind(this);
  verbose = this.add.bind(this);
  fatal = this.add.bind(this);
}

describe('auth e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let users: UserRepository;
  let sessions: SessionRepository;
  let relay: LiveRelayService;
  const logger = new CaptureLogger();
  const routes: { method: string; url: string }[] = [];
  const written: string[] = [];
  let origOut: typeof process.stdout.write;
  let origErr: typeof process.stderr.write;

  const request = (
    method: string,
    url: string,
    opts: { cookie?: string; headers?: Record<string, string>; body?: unknown } = {},
  ) =>
    app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      headers: {
        ...(opts.cookie ? { cookie: `${SESSION_COOKIE}=${opts.cookie}` } : {}),
        ...opts.headers,
      },
      ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
    });

  /** Creates a session directly (no argon2 round trip) and returns its cookie token. */
  async function sessionFor(role: Role): Promise<{ token: string; userId: string }> {
    const user = await users.findByUsername(`u-${role}`);
    const token = randomBytes(32).toString('base64url');
    await sessions.create({
      tokenHash: hashToken(token),
      userId: user!.id,
      expiresAt: new Date(Date.now() + 3_600_000),
      ip: null,
      userAgent: null,
    });
    return { token, userId: user!.id };
  }

  const login = (username: string, password: string) =>
    request('POST', '/auth/login', { headers: CSRF, body: { username, password } });

  const cookieOf = (res: { headers: Record<string, unknown> }): string => {
    const raw = ([] as string[]).concat((res.headers['set-cookie'] as string[]) ?? []);
    const hit = raw.find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    if (!hit) throw new Error('no session cookie');
    return hit.split(';')[0].slice(SESSION_COOKIE.length + 1);
  };

  beforeAll(async () => {
    origOut = process.stdout.write.bind(process.stdout);
    origErr = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((c: unknown, ...r: unknown[]) => {
      written.push(String(c));
      return (origOut as (...a: unknown[]) => boolean)(c, ...r);
    }) as typeof process.stdout.write;
    process.stderr.write = ((c: unknown, ...r: unknown[]) => {
      written.push(String(c));
      return (origErr as (...a: unknown[]) => boolean)(c, ...r);
    }) as typeof process.stderr.write;

    fixture = await createFixture(adminDsn);
    app = await createApp(
      {
        databaseUrl: fixture.dsn,
        host: '127.0.0.1',
        port: 0,
        allowRemote: false,
        auth: 'on',
        liveUrl: undefined,
      },
      logger,
    );
    app
      .getHttpAdapter()
      .getInstance()
      .addHook('onRoute', (r) => {
        for (const m of [r.method].flat()) routes.push({ method: m, url: r.url });
      });
    users = app.get(UserRepository);
    sessions = app.get(SessionRepository);
    relay = app.get(LiveRelayService);
    relay.revalidateIntervalMs = 300;
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    const hash = await app.get(PasswordService).hash(PASSWORD);
    for (const role of ROLES) {
      await users.create({
        username: `u-${role}`,
        displayName: `User ${role}`,
        role,
        passwordHash: hash,
      });
    }
  });

  afterAll(async () => {
    process.stdout.write = origOut;
    process.stderr.write = origErr;
    await app?.close();
    await fixture?.drop();
  });

  const concretePath = (p: string) => p.replace(/:id/g, 'mtr-10').replace(/:key/g, 'p_total');

  describe('route table', () => {
    it('ROUTE_ACCESS lists exactly the routes the API registers', () => {
      const registered = routes
        .filter((r) => r.url.startsWith('/api/v1/') && !['HEAD', 'OPTIONS'].includes(r.method))
        .map((r) => `${r.method} ${r.url.slice('/api/v1'.length)}`)
        .sort();
      expect(registered).toEqual(Object.keys(ROUTE_ACCESS).sort());
    });
  });

  describe('unauthenticated', () => {
    const entries = Object.entries(ROUTE_ACCESS).filter(([, a]) => a !== 'public');

    it.each(entries)('%s -> 401 without a session', async (key) => {
      const [method, path] = key.split(' ');
      const res = await request(method, concretePath(path), { headers: CSRF });
      expect(res.statusCode).toBe(401);
    });

    it('rejects a garbage or unknown cookie', async () => {
      expect((await request('GET', '/devices', { cookie: 'nope' })).statusCode).toBe(401);
      expect(
        (await request('GET', '/devices', { cookie: randomBytes(32).toString('base64url') }))
          .statusCode,
      ).toBe(401);
    });

    it('public routes work without a session', async () => {
      expect((await request('GET', '/health')).statusCode).toBe(200);
      const bad = await login('u-admin', 'wrong');
      expect(bad.statusCode).toBe(401);
      expect(bad.json()).toMatchObject({ message: 'Invalid username or password' });
    });
  });

  describe('role matrix (generated from permissions.ts)', () => {
    const STREAMING = new Set(['GET /live']);
    const cases = Object.entries(ROUTE_ACCESS)
      .filter(([, access]) => access !== 'public')
      .flatMap(([key, access]) => ROLES.map((role) => [key, access, role] as const));

    it.each(cases)('%s (%s) as %s', async (key, access, role) => {
      const [method, path] = key.split(' ');
      const minimum = minimumRoleFor(access)!;
      const allowed = roleAtLeast(role, minimum);
      if (allowed && STREAMING.has(key)) return; // covered by the SSE tests
      const { token } = await sessionFor(role);
      const res = await request(method, concretePath(path), { cookie: token, headers: CSRF });
      if (allowed) expect([401, 403]).not.toContain(res.statusCode);
      else expect(res.statusCode).toBe(403);
    });

    it('permission table is consistent with role helpers', () => {
      for (const role of ROLES) {
        for (const [p, min] of Object.entries(PERMISSIONS)) {
          expect(permissionsForRole(role).includes(p as never)).toBe(roleAtLeast(role, min));
        }
      }
    });
  });

  describe('login / me / sessions / logout', () => {
    it('full session lifecycle', async () => {
      const res = await login('u-operator', PASSWORD);
      expect(res.statusCode).toBe(200);
      const setCookie = ([] as string[]).concat(res.headers['set-cookie'] as string[])[0];
      expect(setCookie).toMatch(/HttpOnly/i);
      expect(setCookie).toMatch(/SameSite=Strict/i);
      expect(setCookie).toMatch(/Path=\//);
      expect(setCookie).not.toMatch(/Secure/i); // plain HTTP in this test
      const token = cookieOf(res);
      expect(token.length).toBeGreaterThanOrEqual(43);

      const body = MeResponseSchema.parse(res.json());
      expect(body.user).toMatchObject({ username: 'u-operator', role: 'operator' });
      expect(body.permissions).toEqual(permissionsForRole('operator'));
      expect(JSON.stringify(res.json())).not.toMatch(/hash|\$argon2/i);

      const me = await request('GET', '/auth/me', { cookie: token });
      expect(me.statusCode).toBe(200);
      expect(MeResponseSchema.parse(me.json()).user.username).toBe('u-operator');

      const list = SessionListSchema.parse(
        (await request('GET', '/auth/sessions', { cookie: token })).json(),
      );
      expect(list.filter((s) => s.current)).toHaveLength(1);

      // only the hash is stored
      const rec = await sessions.findByTokenHash(hashToken(token));
      expect(rec?.tokenHash).not.toBe(token);

      const out = await request('POST', '/auth/logout', { cookie: token, headers: CSRF });
      expect(out.statusCode).toBe(204);
      expect((await request('GET', '/auth/me', { cookie: token })).statusCode).toBe(401);
    });

    it("revokes one of your own sessions, not someone else's", async () => {
      const a = await sessionFor('viewer');
      const b = await sessionFor('viewer');
      const other = await sessionFor('admin');
      const list = SessionListSchema.parse(
        (await request('GET', '/auth/sessions', { cookie: a.token })).json(),
      );
      const otherRec = await sessions.findByTokenHash(hashToken(other.token));
      const bRec = await sessions.findByTokenHash(hashToken(b.token));
      expect(list.map((s) => s.id)).toContain(bRec!.id);
      expect(list.map((s) => s.id)).not.toContain(otherRec!.id);
      expect(
        (
          await request('DELETE', `/auth/sessions/${otherRec!.id}`, {
            cookie: a.token,
            headers: CSRF,
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (await request('DELETE', `/auth/sessions/${bRec!.id}`, { cookie: a.token, headers: CSRF }))
          .statusCode,
      ).toBe(204);
      expect((await request('GET', '/auth/me', { cookie: b.token })).statusCode).toBe(401);
      expect((await request('GET', '/auth/me', { cookie: a.token })).statusCode).toBe(200);
    });

    it('an expired session is rejected', async () => {
      const { token, userId } = await sessionFor('viewer');
      const rec = await sessions.findByTokenHash(hashToken(token));
      await sessions.touch(rec!.id, new Date(), new Date(Date.now() - 1000));
      expect(userId).toBeTruthy();
      expect((await request('GET', '/devices', { cookie: token })).statusCode).toBe(401);
    });

    describe('idle sliding: background polls do not count as activity', () => {
      const fiveMinAgo = () => new Date(Date.now() - 5 * 60_000);
      async function aged(role: Role) {
        const { token } = await sessionFor(role);
        const rec = await sessions.findByTokenHash(hashToken(token));
        const seen = fiveMinAgo();
        await sessions.touch(rec!.id, seen, new Date(Date.now() + 3_600_000));
        return { token, seen: seen.getTime() };
      }
      const lastSeen = async (token: string) =>
        (await sessions.findByTokenHash(hashToken(token)))!.lastSeenAt.getTime();

      it('a background request is served but does not extend the idle timer', async () => {
        const { token, seen } = await aged('viewer');
        const res = await request('GET', '/devices', {
          cookie: token,
          headers: { 'X-Background': '1' },
        });
        expect(res.statusCode).toBe(200);
        expect(await lastSeen(token)).toBe(seen);
      });

      it('a normal request extends it', async () => {
        const { token, seen } = await aged('viewer');
        expect((await request('GET', '/devices', { cookie: token })).statusCode).toBe(200);
        expect(await lastSeen(token)).toBeGreaterThan(seen);
      });

      it('a write never counts as background, whatever the header says', async () => {
        const { token, seen } = await aged('admin');
        // a malformed body is rejected (400) after the guard ran; only the timer matters here
        await request('POST', '/auth/password', {
          cookie: token,
          headers: { ...CSRF, 'X-Background': '1' },
          body: {},
        });
        expect(await lastSeen(token)).toBeGreaterThan(seen);
      });

      it('an expired session is rejected with or without the marker', async () => {
        for (const headers of [{}, { 'X-Background': '1' }] as Record<string, string>[]) {
          const { token } = await sessionFor('viewer');
          const rec = await sessions.findByTokenHash(hashToken(token));
          await sessions.touch(rec!.id, new Date(), new Date(Date.now() - 1000));
          expect((await request('GET', '/devices', { cookie: token, headers })).statusCode).toBe(
            401,
          );
        }
      });

      it('a session idle past the limit is rejected even for a background request', async () => {
        const { token } = await sessionFor('viewer');
        const rec = await sessions.findByTokenHash(hashToken(token));
        await sessions.touch(
          rec!.id,
          new Date(Date.now() - 30 * 24 * 3_600_000),
          new Date(Date.now() + 3_600_000),
        );
        const res = await request('GET', '/devices', {
          cookie: token,
          headers: { 'X-Background': '1' },
        });
        expect(res.statusCode).toBe(401);
      });

      it('GET /auth/me (normal) moves lastSeenAt; with the header it does not; HEAD with header does not', async () => {
        const a = await aged('viewer');
        expect((await request('GET', '/auth/me', { cookie: a.token })).statusCode).toBe(200);
        expect(await lastSeen(a.token)).toBeGreaterThan(a.seen);
        const b = await aged('viewer');
        await request('GET', '/auth/me', { cookie: b.token, headers: { 'X-Background': '1' } });
        expect(await lastSeen(b.token)).toBe(b.seen);
        const c = await aged('viewer');
        await request('HEAD', '/devices', { cookie: c.token, headers: { 'X-Background': '1' } });
        expect(await lastSeen(c.token)).toBe(c.seen);
      });

      it('connecting to the live stream (no header possible) does not move lastSeenAt', async () => {
        if (!app.getHttpServer().listening) await app.listen(0, '127.0.0.1');
        const base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
        const { token, seen } = await aged('viewer');
        const ac = new AbortController();
        const res = await fetch(`${base}/api/v1/live`, {
          headers: { cookie: `${SESSION_COOKIE}=${token}` },
          signal: ac.signal,
        });
        expect(res.status).toBe(200);
        ac.abort();
        expect(await lastSeen(token)).toBe(seen);
      });

      it('CORS preflight allows the X-Background header', async () => {
        const res = await app.inject({
          method: 'OPTIONS',
          url: '/api/v1/devices',
          headers: {
            origin: 'http://localhost:5173',
            'access-control-request-method': 'GET',
            'access-control-request-headers': 'x-background',
          },
        });
        expect(String(res.headers['access-control-allow-headers'])).toContain('x-background');
      });
    });

    it('a disabled user loses access immediately and cannot log in', async () => {
      const u = await users.create({
        username: 'to-disable',
        displayName: 'X',
        role: 'viewer',
        passwordHash: await app.get(PasswordService).hash(PASSWORD),
      });
      const res = await login('to-disable', PASSWORD);
      const token = cookieOf(res);
      await users.setDisabled(u.id, true);
      expect((await request('GET', '/auth/me', { cookie: token })).statusCode).toBe(401);
      expect((await login('to-disable', PASSWORD)).statusCode).toBe(401);
    });

    it('rejects malformed login bodies with 400', async () => {
      const res = await request('POST', '/auth/login', { headers: CSRF, body: { username: 'x' } });
      expect(res.statusCode).toBe(400);
    });
  });

  describe('CSRF', () => {
    it('POST without the header gets 403 (public and protected routes)', async () => {
      const a = await request('POST', '/auth/login', {
        body: { username: 'u-admin', password: PASSWORD },
      });
      expect(a.statusCode).toBe(403);
      const { token } = await sessionFor('admin');
      const b = await request('POST', '/auth/logout', { cookie: token });
      expect(b.statusCode).toBe(403);
      expect((await request('GET', '/auth/me', { cookie: token })).statusCode).toBe(200); // still alive
      const c = await request('POST', '/auth/logout', {
        cookie: token,
        headers: { [CSRF_HEADER]: '0' },
      });
      expect(c.statusCode).toBe(403);
    });

    it('rejects a cross-origin Origin even with the header', async () => {
      const res = await request('POST', '/auth/login', {
        headers: { ...CSRF, origin: 'https://evil.example', host: 'ems.local' },
        body: { username: 'u-admin', password: PASSWORD },
      });
      expect(res.statusCode).toBe(403);
      const same = await request('POST', '/auth/login', {
        headers: { ...CSRF, origin: 'http://ems.local', host: 'ems.local' },
        body: { username: 'u-admin', password: 'wrong' },
      });
      expect(same.statusCode).toBe(401);
    });
  });

  describe('lockout', () => {
    it(`locks the account after ${MAX_FAILURES} failures, even for the right password`, async () => {
      const hash = await app.get(PasswordService).hash(PASSWORD);
      const u = await users.create({
        username: 'lock-me',
        displayName: 'L',
        role: 'viewer',
        passwordHash: hash,
      });
      for (let i = 0; i < MAX_FAILURES; i++) {
        expect((await login('lock-me', 'wrong-' + i)).statusCode).toBe(401);
      }
      const locked = await users.findById(u.id);
      expect(locked?.failedCount).toBe(MAX_FAILURES);
      expect(locked?.lockedUntil && locked.lockedUntil > new Date()).toBe(true);
      const res = await login('lock-me', PASSWORD);
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ message: 'Invalid username or password' });
      expect(res.headers['set-cookie']).toBeUndefined();
    });

    it('4 failures then a success resets the counter', async () => {
      const u = await users.findByUsername('u-engineer');
      for (let i = 0; i < MAX_FAILURES - 1; i++) await login('u-engineer', 'bad');
      expect((await login('u-engineer', PASSWORD)).statusCode).toBe(200);
      expect((await users.findById(u!.id))?.failedCount).toBe(0);
    });
  });

  describe('SSE gate and revalidation', () => {
    let base: string;
    beforeAll(async () => {
      if (!app.getHttpServer().listening) await app.listen(0, '127.0.0.1');
      base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    });

    it('revalidation interval is at most 60 s by default', () => {
      expect(SESSION_REVALIDATE_MS).toBeLessThanOrEqual(60_000);
    });

    it('returns 401 without a cookie', async () => {
      const res = await fetch(`${base}/api/v1/live`);
      expect(res.status).toBe(401);
      await res.body?.cancel();
    });

    it('streams with a session and closes after the session is revoked', async () => {
      const { token } = await sessionFor('viewer');
      const ac = new AbortController();
      const res = await fetch(`${base}/api/v1/live`, {
        headers: { cookie: `${SESSION_COOKIE}=${token}` },
        signal: ac.signal,
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
      let ended = false;
      const reader = res.body!.getReader();
      void (async () => {
        try {
          for (;;) {
            const { done } = await reader.read();
            if (done) break;
          }
          ended = true;
        } catch {
          /* aborted */
        }
      })();
      await new Promise((r) => setTimeout(r, 400));
      expect(ended).toBe(false);
      expect(relay.clientCount()).toBeGreaterThan(0);

      const rec = await sessions.findByTokenHash(hashToken(token));
      await sessions.delete(rec!.id);
      const t0 = Date.now();
      while (!ended && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 50));
      ac.abort();
      expect(ended).toBe(true);
      expect(relay.clientCount()).toBe(0);
    });
  });

  describe('secrets never reach the logs', () => {
    it('password and session token are absent from every log line and stdout/stderr write', async () => {
      const ok = await login('u-viewer', PASSWORD);
      const token = cookieOf(ok);
      await login('u-viewer', PASSWORD + 'x'); // wrong password
      await login('no-such-user', PASSWORD);
      await request('POST', '/auth/login', { headers: CSRF, body: { password: PASSWORD } }); // 400
      await request('POST', '/auth/login', { body: { username: 'u-viewer', password: PASSWORD } }); // 403
      await request('GET', '/devices/mtr-10', { cookie: token });
      await request('GET', '/auth/sessions', { cookie: token });
      await request('POST', '/auth/logout', { cookie: token, headers: CSRF });
      await request('GET', '/devices', { cookie: token }); // 401 with the (now dead) token
      for (let i = 0; i < MAX_FAILURES; i++) await login('u-viewer', 'bad' + PASSWORD);

      const everything = [...logger.lines, ...written].join('\n');
      expect(everything.length).toBeGreaterThan(0); // the capture works
      expect(everything).not.toContain(PASSWORD);
      expect(everything).not.toContain(token);
      expect(everything).not.toContain(hashToken(token));
    });
  });
});
