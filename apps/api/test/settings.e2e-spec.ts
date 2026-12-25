import { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  LIMIT_NAMES,
  LIMIT_SETTING_KEYS,
  SETTING_CONTRACT_MDI_KW,
  SETTING_DEMAND_INTERVAL_MIN,
  SETTING_DEMAND_METHOD,
  SETTING_EMISSION_FACTOR,
  SiteSettingsUpdateSchema,
} from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const DEMAND_DEFAULT = { demandIntervalMin: 30, demandMethod: 'fixed' };
/** A site where none of the "Limits and targets" numbers was entered. */
const NO_LIMITS = Object.fromEntries(LIMIT_NAMES.map((n) => [n, null]));
/**
 * Every app.site_setting key that PUT /settings/site/:id can write. The same table also holds rows the alarm engine
 * writes on its own, at any moment (its markers), so a test must ask for these keys and not for the whole table.
 */
const PUT_KEYS = [
  SETTING_CONTRACT_MDI_KW,
  SETTING_EMISSION_FACTOR,
  SETTING_DEMAND_INTERVAL_MIN,
  SETTING_DEMAND_METHOD,
  ...Object.values(LIMIT_SETTING_KEYS),
];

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
      ...NO_LIMITS,
      ...DEMAND_DEFAULT,
      siteId: 's1',
      contractMdiKw: null,
      emissionFactorKgPerKwh: null,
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
      ...NO_LIMITS,
      ...DEMAND_DEFAULT,
      siteId: 's1',
      contractMdiKw: 1500,
      emissionFactorKgPerKwh: null,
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
        ...NO_LIMITS,
        ...DEMAND_DEFAULT,
        siteId: 's1',
        contractMdiKw: 1800,
        emissionFactorKgPerKwh: null,
      });
      const b = await call('PUT', '/settings/site/s1', { emissionFactorKgPerKwh: 0.45 });
      expect(b.body).toEqual({
        ...NO_LIMITS,
        ...DEMAND_DEFAULT,
        siteId: 's1',
        contractMdiKw: 1800,
        emissionFactorKgPerKwh: 0.45,
      });
      // all the keys a PUT can write, so a row for a setting that was not sent would show too
      expect(PUT_KEYS).toHaveLength(Object.keys(SiteSettingsUpdateSchema.shape).length);
      const rows = await c.query(
        `SELECT key, value FROM app.site_setting WHERE site_id = 's1' AND key = ANY($1) ORDER BY key`,
        [PUT_KEYS],
      );
      expect(rows.rows).toEqual([
        { key: 'contract_mdi_kw', value: { v: 1800 } },
        { key: 'emission_factor_kg_per_kwh', value: { v: 0.45 } },
      ]);
      const cleared = await call('PUT', '/settings/site/s1', { contractMdiKw: null });
      expect(cleared.body).toEqual({
        ...NO_LIMITS,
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

  it('every limit is stored, audited and cleared under its own key', async () => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(`DELETE FROM app.site_setting WHERE site_id = 's1'`);
      const set = await call('PUT', '/settings/site/s1', { pfAlarmMin: 0.95, vlnNominalV: 240 });
      expect(set.body).toMatchObject({ ...NO_LIMITS, pfAlarmMin: 0.95, vlnNominalV: 240 });
      const cleared = await call('PUT', '/settings/site/s1', { pfAlarmMin: null });
      expect(cleared.body).toMatchObject({ pfAlarmMin: null, vlnNominalV: 240 });
      const audit = await c.query(
        `SELECT detail FROM app.audit_event WHERE action = 'settings_update' AND detail ? 'pfAlarmMin'
          ORDER BY id`,
      );
      expect(audit.rows.map((r) => r.detail.pfAlarmMin)).toEqual([0.95, null]);
    } finally {
      await c.end();
    }
    expect((await call('PUT', '/settings/site/s1', { pfAlarmMin: 1.2 })).status).toBe(400);
    expect((await call('PUT', '/settings/site/s1', { voltageAlarmPct: 60 })).status).toBe(400);
  });

  it('PUT rejects bad values and unknown keys; 404 for an unknown site', async () => {
    expect((await call('PUT', '/settings/site/s1', { contractMdiKw: -5 })).status).toBe(400);
    expect((await call('PUT', '/settings/site/s1', { contractMdiKw: 'x' })).status).toBe(400);
    expect((await call('PUT', '/settings/site/s1', { colour: 'red' })).status).toBe(400);
    expect((await call('PUT', '/settings/site/nope', { contractMdiKw: 5 })).status).toBe(404);
  });
});
