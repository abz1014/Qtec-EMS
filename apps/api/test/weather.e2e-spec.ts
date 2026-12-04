import { randomBytes } from 'node:crypto';
import { createServer, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, ROLES, Role, SESSION_COOKIE } from '@qtech-ems/contracts';
import { createApp } from '../src/app.factory';
import { AuditRepository, SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const UPSTREAM = {
  current: {
    temperature_2m: 30.1,
    apparent_temperature: 33,
    weather_code: 0,
    wind_speed_10m: 9,
    wind_direction_10m: 180,
    is_day: 1,
  },
  daily: {
    temperature_2m_max: [33, 35, 34],
    temperature_2m_min: [23, 24, 23],
    precipitation_probability_max: [0, 5, 10],
    precipitation_sum: [0, 0, 0],
  },
};
const LAHORE = { name: 'Lahore', latitude: 31.5204, longitude: 74.3587 };
const CSRF = { [CSRF_HEADER]: CSRF_VALUE };

/** No real network: Open-Meteo is a local stub server. */
describe('weather e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let stub: Server;
  let upstreamHits = 0;
  let upstreamUp = true;
  const tokens = new Map<string, string>();

  beforeAll(async () => {
    stub = createServer((_req, res) => {
      upstreamHits++;
      if (!upstreamUp) {
        res.statusCode = 503;
        res.end('down');
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(UPSTREAM));
    });
    await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;

    fixture = await createFixture(adminDsn);
    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'on',
      liveUrl: undefined,
      weatherEnabled: true,
      weatherBaseUrl: base,
      weatherRefreshMs: 0,
    });
    const users = app.get(UserRepository);
    const sessions = app.get(SessionRepository);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    for (const role of ROLES) {
      const u = await users.create({
        username: `u-${role}`,
        displayName: role,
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
      tokens.set(role, token);
    }
  });

  afterAll(async () => {
    await app?.close();
    await new Promise<void>((r) => stub?.close(() => r()));
    await fixture?.drop();
  });

  const call = async (who: Role | null, method: 'GET' | 'PUT', url: string, body?: unknown) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...CSRF,
        ...(who ? { cookie: `${SESSION_COOKIE}=${tokens.get(who)}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : null) as any };
  };

  it('requires a session', async () => {
    expect((await call(null, 'GET', '/weather')).status).toBe(401);
    expect((await call(null, 'PUT', '/weather/location', LAHORE)).status).toBe(401);
  });

  it('no location: configured false, no upstream call', async () => {
    const r = await call('viewer', 'GET', '/weather');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ configured: false, online: false, tempC: null, location: null });
    expect((await call('viewer', 'GET', '/weather/location')).body).toEqual({ location: null });
    expect(upstreamHits).toBe(0);
  });

  it('role matrix: only engineer and admin may set the location', async () => {
    for (const role of ['viewer', 'operator'] as const) {
      expect((await call(role, 'PUT', '/weather/location', LAHORE)).status).toBe(403);
    }
    expect((await call('engineer', 'PUT', '/weather/location', { name: '' })).status).toBe(400);
    expect(
      (await call('engineer', 'PUT', '/weather/location', { ...LAHORE, latitude: 91 })).status,
    ).toBe(400);
    const ok = await call('engineer', 'PUT', '/weather/location', LAHORE);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ location: LAHORE });
    expect((await call('admin', 'PUT', '/weather/location', LAHORE)).status).toBe(200);
  });

  it('saving the location audits and refreshes; GET serves the mapped weather', async () => {
    const audit = await app.get(AuditRepository).list({ limit: 50 });
    expect(
      audit.filter((a) => a.action === 'weather_location_update').length,
    ).toBeGreaterThanOrEqual(1);
    for (const role of ROLES) {
      const r = await call(role, 'GET', '/weather');
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({
        configured: true,
        online: true,
        tempC: 30.1,
        icon: 'clear',
        isDay: true,
        today: { highC: 35, lowC: 24 },
        location: LAHORE,
      });
    }
    expect((await call('viewer', 'GET', '/weather/location')).body).toEqual({ location: LAHORE });
  });

  it('upstream down: the API still answers 200 with online false', async () => {
    upstreamUp = false;
    const r = await call('engineer', 'PUT', '/weather/location', {
      name: 'Karachi',
      latitude: 24.86,
      longitude: 67.01,
    });
    expect(r.status).toBe(200);
    const w = await call('viewer', 'GET', '/weather');
    expect(w.status).toBe(200);
    expect(w.body).toMatchObject({ configured: true, online: false, tempC: null, icon: null });
    expect(w.body.location.name).toBe('Karachi');
  });

  it('null clears the location', async () => {
    const r = await call('admin', 'PUT', '/weather/location', null);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ location: null });
    expect((await call('viewer', 'GET', '/weather')).body.configured).toBe(false);
  });
});
