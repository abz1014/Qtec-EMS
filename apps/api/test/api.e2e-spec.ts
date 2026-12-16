import { AppConfig } from '../src/config';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const config = (databaseUrl: string): AppConfig => ({
  databaseUrl,
  host: '127.0.0.1',
  port: 0,
  allowRemote: false,
  auth: 'off',
});

describe('API e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    app = await createApp(config(fixture.dsn), false);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  const get = async (url: string) => {
    const res = await app.inject({ method: 'GET', url: `/api/v1${url}` });
    return { status: res.statusCode, body: res.json() };
  };

  it('GET /health is ok', async () => {
    const r = await get('/health');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      status: 'ok',
      db: 'up',
      live: 'down',
      loginLimiter: 'db',
      version: expect.any(String),
      alarmWrites: {
        queued: expect.any(Number),
        coalesced: expect.any(Number),
        extremesMerged: expect.any(Number),
        dropped: expect.any(Number),
        deadLetters: expect.any(Number),
      },
    });
  });

  it('GET /devices lists devices', async () => {
    const r = await get('/devices');
    expect(r.status).toBe(200);
    expect(r.body).toEqual([
      {
        id: 'empty-1',
        name: 'No tags',
        template: 'generic',
        unit_id: 12,
        connection: 'tcp1',
        enabled: true,
      },
      {
        id: 'mtr-10',
        name: 'Meter 10',
        template: 'generic',
        unit_id: 10,
        connection: 'tcp1',
        enabled: true,
      },
      {
        id: 'mtr-11',
        name: 'Meter 11',
        template: 'generic',
        unit_id: 11,
        connection: 'tcp1',
        enabled: false,
        retired_at: null, // retired with no known date (OD-05)
      },
    ]);
  });

  it('GET /devices/:id returns one device', async () => {
    const r = await get('/devices/mtr-10');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: 'mtr-10', unit_id: 10 });
  });

  it('GET /devices/:id is 404 for a missing device', async () => {
    const r = await get('/devices/nope');
    expect(r.status).toBe(404);
    expect(r.body).toEqual({
      statusCode: 404,
      error: 'Not Found',
      message: 'device "nope" not found',
    });
  });

  it('GET /devices/:id/tags returns tags ordered by key', async () => {
    const r = await get('/devices/mtr-10/tags');
    expect(r.status).toBe(200);
    expect(r.body).toEqual([
      { key: 'e_import', unit: 'Wh', is_counter: true, meta: {} },
      { key: 'p_total', unit: 'W', is_counter: false, meta: { register: 100 } },
    ]);
  });

  it('tags: empty list for a device without tags, 404 for a missing device', async () => {
    expect((await get('/devices/empty-1/tags')).body).toEqual([]);
    expect((await get('/devices/nope/tags')).status).toBe(404);
  });

  it('rejects malformed ids with 400', async () => {
    for (const bad of ['a%20b', 'a%27b', 'x'.repeat(65), '%C3%A9']) {
      const r = await get(`/devices/${bad}`);
      expect(r.status).toBe(400);
      expect(r.body).toMatchObject({ statusCode: 400, error: 'Bad Request' });
      expect((await get(`/devices/${bad}/tags`)).status).toBe(400);
    }
  });

  it('unknown routes give a JSON 404 without stack traces', async () => {
    const r = await get('/nothing');
    expect(r.status).toBe(404);
    expect(Object.keys(r.body).sort()).toEqual(['error', 'message', 'statusCode']);
  });

  it('has no write routes', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/devices' });
    expect(res.statusCode).toBe(404);
  });
});

describe('API e2e with unreachable database', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    // Port 1 on loopback: connection refused.
    app = await createApp(config('postgres://u:p@127.0.0.1:1/none'), false);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('GET /health reports db down (503)', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({
      status: 'degraded',
      db: 'down',
      live: 'down',
      loginLimiter: 'memory',
      version: expect.any(String),
      alarmWrites: {
        queued: expect.any(Number),
        coalesced: expect.any(Number),
        extremesMerged: expect.any(Number),
        dropped: expect.any(Number),
        deadLetters: expect.any(Number),
      },
    });
  });

  it('GET /devices is 503 with a generic message', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/devices' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({
      statusCode: 503,
      error: 'Service Unavailable',
      message: 'Database unavailable',
    });
  });
});
