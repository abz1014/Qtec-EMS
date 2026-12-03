import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

describe('site settings e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  const call = async (method: 'GET' | 'PUT', url: string, body?: unknown) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      payload: body === undefined ? undefined : JSON.stringify(body),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.statusCode, body: res.json() as any };
  };

  it('starts unset, then stores values as {"v": n} and merges updates', async () => {
    const empty = await call('GET', '/settings/site/s1');
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({
      siteId: 's1',
      contractMdiKw: null,
      emissionFactorKgPerKwh: null,
      updatedAt: null,
    });

    const a = await call('PUT', '/settings/site/s1', { contractMdiKw: 1500 });
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ contractMdiKw: 1500, emissionFactorKgPerKwh: null });
    expect(typeof a.body.updatedAt).toBe('string');

    const b = await call('PUT', '/settings/site/s1', { emissionFactorKgPerKwh: 0.45 });
    expect(b.body).toMatchObject({ contractMdiKw: 1500, emissionFactorKgPerKwh: 0.45 });
    expect((await call('GET', '/settings/site/s1')).body).toMatchObject({
      contractMdiKw: 1500,
      emissionFactorKgPerKwh: 0.45,
    });

    const cleared = await call('PUT', '/settings/site/s1', { contractMdiKw: null });
    expect(cleared.body).toMatchObject({ contractMdiKw: null, emissionFactorKgPerKwh: 0.45 });
  });

  it('rejects bad values and unknown keys, 404 for an unknown site', async () => {
    expect((await call('PUT', '/settings/site/s1', { contractMdiKw: -5 })).status).toBe(400);
    expect((await call('PUT', '/settings/site/s1', { contractMdiKw: 'x' })).status).toBe(400);
    expect((await call('PUT', '/settings/site/s1', { colour: 'red' })).status).toBe(400);
    expect((await call('GET', '/settings/site/nope')).status).toBe(404);
    expect((await call('PUT', '/settings/site/nope', { contractMdiKw: 5 })).status).toBe(404);
  });
});
