import { createHash } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE } from '@qtech-ems/contracts';
import { GLOBAL_PREFIX, buildCsp, createApp } from '../src/app.factory';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { AuthService } from '../src/auth/auth.service';
import { PasswordService } from '../src/auth/password.service';
import { AppConfig } from '../src/config';
import { LiveRelayService } from '../src/live/live-relay.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const PASSWORD = 'Hardening-Pass-7c41e9d2';
const CSRF = { [CSRF_HEADER]: CSRF_VALUE };

describe('AUTH=off is loopback-only and not drivable from another site', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    // Port 1: no database is needed for /auth/me and /auth/logout in AUTH=off mode.
    app = await createApp(
      {
        databaseUrl: 'postgres://u:p@127.0.0.1:1/none',
        host: '127.0.0.1',
        port: 0,
        allowRemote: false,
        auth: 'off',
        liveUrl: undefined,
      },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });
  afterAll(async () => {
    await app?.close();
  });

  const call = (method: string, headers: Record<string, string>) =>
    app.inject({
      method: method as 'GET',
      url: `/${GLOBAL_PREFIX}/auth/${method === 'GET' ? 'me' : 'logout'}`,
      headers,
    });

  it('answers loopback Host names', async () => {
    for (const host of ['localhost:3118', '127.0.0.1:3118', '[::1]:3118', 'localhost']) {
      expect((await call('GET', { host })).statusCode).toBe(200);
    }
  });

  it('rejects a non-loopback Host (DNS rebinding)', async () => {
    for (const host of [
      'evil.example',
      'evil.example:3118',
      '192.168.1.5:3118',
      'localhost.evil.example',
    ]) {
      const res = await call('GET', { host });
      expect(res.statusCode).toBe(403);
    }
  });

  it('rejects a cross-origin write even though no login exists', async () => {
    const evil = await call('POST', { host: 'localhost:3118', origin: 'http://evil.example' });
    expect(evil.statusCode).toBe(403);
    const same = await call('POST', { host: 'localhost:3118', origin: 'http://localhost:3118' });
    expect(same.statusCode).toBe(204);
    const noOrigin = await call('POST', { host: 'localhost:3118' }); // curl, scripts
    expect(noOrigin.statusCode).toBe(204);
  });

  it('sets browser hardening headers and never caches API responses', async () => {
    const res = await call('GET', { host: 'localhost:3118' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(String(res.headers['content-security-policy'])).toContain("frame-ancestors 'none'");
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['strict-transport-security']).toBeUndefined(); // plain http
  });
});

describe('buildCsp', () => {
  it('allows the inline theme bootstrap by hash only', () => {
    const inline = "try { document.documentElement.dataset.theme = 'light'; } catch (e) {}";
    const html = `<html><head><script>${inline}</script></head><body><script type="module" src="/assets/a.js"></script></body></html>`;
    const csp = buildCsp(html);
    const hash = createHash('sha256').update(inline).digest('base64');
    expect(csp).toContain(`'sha256-${hash}'`);
    expect(csp.match(/sha256-/g)).toHaveLength(1); // the module script with src needs no hash
    expect(csp.split('; ').find((d) => d.startsWith('script-src'))).not.toContain('unsafe-inline');
    expect(csp).toMatch(/script-src 'self' 'sha256-[^']+';/);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(buildCsp(undefined)).toContain("script-src 'self';");
  });
});

describe('HSTS behind a TLS-terminating proxy', () => {
  it('is sent when TLS_OFFLOAD is set', async () => {
    const app = await createApp(
      {
        databaseUrl: 'postgres://u:p@127.0.0.1:1/none',
        host: '127.0.0.1',
        port: 0,
        allowRemote: false,
        auth: 'on',
        tlsOffload: true,
        liveUrl: undefined,
      },
      false,
    );
    try {
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
      const res = await app.inject({ method: 'GET', url: `/${GLOBAL_PREFIX}/health` });
      expect(res.headers['strict-transport-security']).toContain('max-age=');
    } finally {
      await app.close();
    }
  });
});

describe('per-IP limiter and X-Forwarded-For', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
  });
  afterAll(async () => {
    await fixture?.drop();
  });

  const start = async (extra: Partial<AppConfig>) => {
    const app = await createApp(
      {
        databaseUrl: fixture.dsn,
        host: '127.0.0.1',
        port: 0,
        allowRemote: false,
        auth: 'on',
        liveUrl: undefined,
        ...extra,
      },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    return app;
  };

  const attempt = (app: NestFastifyApplication, xff?: string) =>
    app.inject({
      method: 'POST',
      url: `/${GLOBAL_PREFIX}/auth/login`,
      headers: { ...CSRF, ...(xff ? { 'x-forwarded-for': xff } : {}) },
      payload: { username: 'nobody', password: 'wrong-password-123' },
    });

  it('ignores X-Forwarded-For by default (rotating it does not reset the limiter)', async () => {
    const app = await start({});
    try {
      for (let i = 0; i < 20; i++) expect((await attempt(app, `10.0.0.${i}`)).statusCode).toBe(401);
      const blocked = await attempt(app, '10.9.9.9');
      expect(blocked.statusCode).toBe(401);
      expect(blocked.json()).toMatchObject({ message: expect.stringContaining('Too many') });
      expect(blocked.headers['retry-after']).toBe('900');
    } finally {
      await app.close();
    }
  });

  it('with TRUST_PROXY the proxy-reported client IP is what is limited', async () => {
    const app = await start({ tlsOffload: true, trustProxy: ['loopback'] });
    try {
      for (let i = 0; i < 20; i++) await attempt(app, '203.0.113.7');
      const blocked = await attempt(app, '203.0.113.7');
      expect(blocked.json()).toMatchObject({ message: expect.stringContaining('Too many') });
      // Another client behind the same proxy is not locked out by it.
      const other = await attempt(app, '203.0.113.8');
      expect(other.json()).toMatchObject({ message: 'Invalid username or password' });
    } finally {
      await app.close();
    }
  });
});

describe('session expiry closes the live stream (idle and absolute timeouts, shortened by config)', () => {
  let fixture: Fixture;
  const apps: NestFastifyApplication[] = [];

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
  });
  afterAll(async () => {
    for (const a of apps) await a.close();
    await fixture?.drop();
  });

  async function boot(extra: Partial<AppConfig>) {
    const app = await createApp(
      {
        databaseUrl: fixture.dsn,
        host: '127.0.0.1',
        port: 0,
        allowRemote: false,
        auth: 'on',
        liveUrl: undefined,
        ...extra,
      },
      false,
    );
    apps.push(app);
    app.get(LiveRelayService).revalidateIntervalMs = 200;
    await app.init();
    await app.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    const users = app.get(UserRepository);
    const name = `sse-${apps.length}`;
    await users.create({
      username: name,
      displayName: name,
      role: 'viewer',
      passwordHash: await app.get(PasswordService).hash(PASSWORD),
    });
    const res = await fetch(`${base}/${GLOBAL_PREFIX}/auth/login`, {
      method: 'POST',
      headers: { ...CSRF, 'content-type': 'application/json' },
      body: JSON.stringify({ username: name, password: PASSWORD }),
    });
    expect(res.status).toBe(200);
    const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];
    expect(cookie.startsWith(`${SESSION_COOKIE}=`)).toBe(true);
    return { app, base, cookie };
  }

  /** Opens /live and resolves with how long the server kept it open (ms), or -1 on a timeout. */
  async function streamLifetime(base: string, cookie: string, limitMs: number): Promise<number> {
    const ac = new AbortController();
    const started = Date.now();
    const res = await fetch(`${base}/${GLOBAL_PREFIX}/live`, {
      headers: { cookie },
      signal: ac.signal,
    });
    expect(res.status).toBe(200);
    const timer = setTimeout(() => ac.abort(), limitMs);
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) void chunk;
      return Date.now() - started;
    } catch {
      return -1;
    } finally {
      clearTimeout(timer);
    }
  }

  const me = (base: string, cookie: string) =>
    fetch(`${base}/${GLOBAL_PREFIX}/auth/me`, { headers: { cookie } });

  it('idle timeout: the stream ends soon after the session goes idle, then /auth/me is 401', async () => {
    const { base, cookie } = await boot({ sessionIdleMs: 1500 });
    expect((await me(base, cookie)).status).toBe(200);
    const lived = await streamLifetime(base, cookie, 8000);
    expect(lived).toBeGreaterThan(800); // not closed immediately
    expect(lived).toBeLessThan(4000); // closed by the revalidation after the 1.5 s idle limit
    expect((await me(base, cookie)).status).toBe(401);
    // A reconnect (what EventSource does) is refused: the web app then routes to /login.
    const again = await fetch(`${base}/${GLOBAL_PREFIX}/live`, { headers: { cookie } });
    expect(again.status).toBe(401);
  }, 20000);

  it('absolute timeout: a session kept alive by activity still ends at its absolute lifetime', async () => {
    const { app, base, cookie } = await boot({ sessionIdleMs: 3_600_000, sessionAbsoluteMs: 1500 });
    // Activity pushes the idle expiry an hour out; only the absolute limit can end it now.
    const sessions = app.get(SessionRepository);
    const hash = createHash('sha256')
      .update(cookie.slice(SESSION_COOKIE.length + 1))
      .digest('hex');
    const s = (await sessions.findByTokenHash(hash))!;
    await sessions.touch(s.id, new Date(), new Date(Date.now() + 3_600_000));
    expect((await me(base, cookie)).status).toBe(200);
    const lived = await streamLifetime(base, cookie, 8000);
    expect(lived).toBeGreaterThan(0);
    expect(lived).toBeLessThan(4000);
    expect((await me(base, cookie)).status).toBe(401);
  }, 20000);

  it('expired session rows are purged', async () => {
    const { app } = await boot({});
    const users = app.get(UserRepository);
    const sessions = app.get(SessionRepository);
    const u = (await users.list())[0];
    const old = await sessions.create({
      tokenHash: createHash('sha256').update('expired-token').digest('hex'),
      userId: u.id,
      expiresAt: new Date(Date.now() - 60_000),
      ip: null,
      userAgent: null,
    });
    const purged = await app.get(AuthService).purgeExpired();
    expect(purged).toBeGreaterThanOrEqual(1);
    expect(await sessions.findByTokenHash(old.tokenHash)).toBeNull();
  }, 20000);
});
