import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, LIMIT_NAMES, SESSION_COOKIE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { UserRepository } from '../src/app-db/app.repositories';
import { PasswordService } from '../src/auth/password.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const DEMAND_DEFAULT = { demandIntervalMin: 30, demandMethod: 'fixed' };
/** A site where none of the "Limits and targets" numbers was entered. */
const NO_LIMITS = {
  ...Object.fromEntries(LIMIT_NAMES.map((n) => [n, null])),
  energyGuardTolerance: null,
};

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
        `INSERT INTO app.site_setting (site_id, key, value)
         VALUES ('s1', 'emission_factor_kg_per_kwh', '{"v": 0}')`,
      );
      // the contract MDI is the site's sanctioned load
      await c.query(
        `INSERT INTO app.sanctioned_load (id, connection_id, kw)
         SELECT gen_random_uuid(), id, 1500 FROM app.utility_connection WHERE site_id = 's1'`,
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
      // the alarm engine writes its own alarm_* rows here at any moment; every other row must be one that was sent
      const rows = await c.query(
        `SELECT key, value FROM app.site_setting WHERE site_id = 's1' AND key NOT LIKE 'alarm\\_%' ORDER BY key`,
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

  it('the energy guard tolerance is stored, audited, read by the guard and cleared', async () => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    const inForce = async () =>
      (
        await c.query(
          `SELECT DISTINCT ON (device_id) tolerance::float8 AS t FROM energy_guard_limit
            ORDER BY device_id, effective_from DESC`,
        )
      ).rows.map((r) => r.t as number);
    try {
      const save = (to: number | null, was: number | null) =>
        call('PUT', '/settings/site/s1', {
          energyGuardTolerance: to,
          energyGuardToleranceWas: was,
        });
      const set = await save(2, null);
      expect(set.body.energyGuardTolerance).toBe(2);
      const devices = await inForce();
      expect(devices.length).toBeGreaterThan(0);
      expect(new Set(devices)).toEqual(new Set([2]));
      // a second admin who still sees "not set": refused, and nothing of the request is stored
      const late = await call('PUT', '/settings/site/s1', {
        energyGuardTolerance: 3,
        energyGuardToleranceWas: null,
        contractMdiKw: 4321,
      });
      expect(late.status).toBe(409);
      expect(late.body.message).toMatch(
        /perhaps by your own earlier save\. This save was not stored\./,
      );
      const now = await get('/settings/site/s1');
      expect(now.body.energyGuardTolerance).toBe(2);
      expect(now.body.contractMdiKw).not.toBe(4321);
      expect(new Set(await inForce())).toEqual(new Set([2]));
      const cleared = await save(null, 2);
      expect(cleared.body.energyGuardTolerance).toBeNull();
      expect(new Set(await inForce())).toEqual(new Set([1.5]));
      const audit = await c.query(
        `SELECT detail FROM app.audit_event
          WHERE action = 'settings_update' AND detail ? 'energyGuardTolerance' ORDER BY id`,
      );
      expect(
        audit.rows.map((r) => [
          r.detail.previous.energyGuardTolerance,
          r.detail.energyGuardTolerance,
        ]),
      ).toEqual([
        [null, 2],
        [2, null],
      ]);
      expect(audit.rows.every((r) => !('energyGuardToleranceWas' in r.detail))).toBe(true);
      // from a stored "cleared" value, and two saves at the very same time: exactly one passes
      const both = await Promise.all([save(4, null), save(5, null)]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      // a value of 0 or below, written past the API, reads as "not set": a save from null replaces it
      await c.query(
        `UPDATE app.site_setting SET value = '{"v": -2}' WHERE key = 'energy_guard_tolerance'`,
      );
      expect((await get('/settings/site/s1')).body.energyGuardTolerance).toBeNull();
      expect((await save(2, null)).status).toBe(200);
      // each of the two fields needs the other
      for (const half of [{ energyGuardTolerance: 2 }, { energyGuardToleranceWas: 2 }])
        expect((await call('PUT', '/settings/site/s1', half)).status).toBe(400);
    } finally {
      await c.end();
    }
    for (const bad of [0.9, 11, 0])
      expect(
        (
          await call('PUT', '/settings/site/s1', {
            energyGuardTolerance: bad,
            energyGuardToleranceWas: null,
          })
        ).status,
      ).toBe(400);
  });

  it('PUT rejects bad values and unknown keys; 404 for an unknown site', async () => {
    expect((await call('PUT', '/settings/site/s1', { contractMdiKw: -5 })).status).toBe(400);
    expect((await call('PUT', '/settings/site/s1', { contractMdiKw: 'x' })).status).toBe(400);
    expect((await call('PUT', '/settings/site/s1', { colour: 'red' })).status).toBe(400);
    expect((await call('PUT', '/settings/site/nope', { contractMdiKw: 5 })).status).toBe(404);
  });
});

describe('energy guard tolerance, signed in', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'on' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  it('only an administrator changes it', async () => {
    const password = 'Correct-Horse-Battery-1';
    const hash = await app.get(PasswordService).hash(password);
    const put = async (role: 'engineer' | 'admin') => {
      await app
        .get(UserRepository)
        .create({ username: `u-${role}`, displayName: role, role, passwordHash: hash });
      const login = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { [CSRF_HEADER]: CSRF_VALUE },
        payload: { username: `u-${role}`, password },
      });
      const cookie = ([] as string[])
        .concat(login.headers['set-cookie'] as string[])
        .find((x) => x.startsWith(`${SESSION_COOKIE}=`))!
        .split(';')[0]!;
      return app.inject({
        method: 'PUT',
        url: '/api/v1/settings/site/s1',
        headers: { [CSRF_HEADER]: CSRF_VALUE, cookie },
        payload: { energyGuardTolerance: 2, energyGuardToleranceWas: null },
      });
    };
    expect((await put('engineer')).statusCode).toBe(403);
    expect((await put('admin')).statusCode).toBe(200);
  });
});
