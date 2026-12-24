import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const DEMAND_DEFAULT = { demandIntervalMin: 30, demandMethod: 'fixed' };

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

  const call = async (method: 'GET' | 'PUT', url: string, payload?: unknown) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: payload === undefined ? {} : { 'content-type': 'application/json' },
      payload: payload === undefined ? undefined : JSON.stringify(payload),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.statusCode, body: res.json() as any };
  };
  const get = (url: string) => call('GET', url);

  it('returns nulls for settings that were never set', async () => {
    const r = await get('/settings/site/s1');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      siteId: 's1',
      contractMdiKw: null,
      emissionFactorKgPerKwh: null,
      ...DEMAND_DEFAULT,
    });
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
    expect(r.body).toEqual({
      siteId: 's1',
      contractMdiKw: 1500,
      emissionFactorKgPerKwh: null,
      ...DEMAND_DEFAULT,
    });
  });

  it('404 for an unknown site', async () => {
    expect((await get('/settings/site/nope')).status).toBe(404);
  });

  it('PUT stores {"v": n}, merges updates and clears with null', async () => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(`DELETE FROM app.site_setting WHERE site_id = 's1'`);
      const a = await call('PUT', '/settings/site/s1', { contractMdiKw: 1800 });
      expect(a.status).toBe(200);
      expect(a.body).toEqual({
        siteId: 's1',
        contractMdiKw: 1800,
        emissionFactorKgPerKwh: null,
        ...DEMAND_DEFAULT,
      });
      const b = await call('PUT', '/settings/site/s1', { emissionFactorKgPerKwh: 0.45 });
      expect(b.body).toEqual({
        siteId: 's1',
        contractMdiKw: 1800,
        emissionFactorKgPerKwh: 0.45,
        ...DEMAND_DEFAULT,
      });
      const rows = await c.query(
        `SELECT key, value FROM app.site_setting WHERE site_id = 's1' AND key NOT IN ('alarm_engine_alive', 'alarm_catchup_pending') ORDER BY key`,
      );
      expect(rows.rows).toEqual([
        { key: 'contract_mdi_kw', value: { v: 1800 } },
        { key: 'emission_factor_kg_per_kwh', value: { v: 0.45 } },
      ]);
      const cleared = await call('PUT', '/settings/site/s1', { contractMdiKw: null });
      expect(cleared.body).toEqual({
        siteId: 's1',
        contractMdiKw: null,
        emissionFactorKgPerKwh: 0.45,
        ...DEMAND_DEFAULT,
      });
      expect((await get('/settings/site/s1')).body.contractMdiKw).toBeNull();
      const audit = await c.query(
        `SELECT detail FROM app.audit_event WHERE action = 'settings_update'`,
      );
      expect(audit.rowCount).toBe(3);
    } finally {
      await c.end();
    }
  });

  it('PUT rejects bad values and unknown keys; 404 for an unknown site', async () => {
    expect((await call('PUT', '/settings/site/s1', { contractMdiKw: -5 })).status).toBe(400);
    expect((await call('PUT', '/settings/site/s1', { contractMdiKw: 'x' })).status).toBe(400);
    expect((await call('PUT', '/settings/site/s1', { colour: 'red' })).status).toBe(400);
    expect((await call('PUT', '/settings/site/nope', { contractMdiKw: 5 })).status).toBe(404);
  });
});
