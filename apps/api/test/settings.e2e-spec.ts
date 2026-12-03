import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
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

  const get = async (url: string) => {
    const res = await app.inject({ method: 'GET', url: `/api/v1${url}` });
    return { status: res.statusCode, body: res.json() };
  };

  it('returns nulls for settings that were never set', async () => {
    const r = await get('/settings/site/s1');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ siteId: 's1', contractMdiKw: null, emissionFactorKgPerKwh: null });
  });

  it('reads the stored values and ignores anything that is not a positive number', async () => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(
        `INSERT INTO app.site_setting (site_id, key, value) VALUES
           ('s1', 'contract_mdi_kw', '{"v": 1500}'), ('s1', 'emission_factor_kg_per_kwh', '{"v": 0}')`,
      );
    } finally {
      await c.end();
    }
    const r = await get('/settings/site/s1');
    expect(r.body).toEqual({ siteId: 's1', contractMdiKw: 1500, emissionFactorKgPerKwh: null });
  });

  it('404 for an unknown site', async () => {
    expect((await get('/settings/site/nope')).status).toBe(404);
  });
});
