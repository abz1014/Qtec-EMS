import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { UserRepository } from '../src/app-db/app.repositories';
import { PasswordService } from '../src/auth/password.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const PW = 'Correct-Horse-Battery-1';
const CSRF = { [CSRF_HEADER]: CSRF_VALUE };

describe('device settings e2e (GET/PUT /devices/:id/settings)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  const tokens: Record<string, string> = {};

  const call = (method: string, url: string, role: string, body?: unknown) =>
    app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      headers: { ...CSRF, cookie: `${SESSION_COOKIE}=${tokens[role]}` },
      ...(body !== undefined ? { payload: body as object } : {}),
    });

  beforeAll(async () => {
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
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const users = app.get(UserRepository);
    const hash = await app.get(PasswordService).hash(PW);
    for (const role of ['viewer', 'operator', 'engineer', 'admin'] as const) {
      await users.create({
        username: `u-${role}`,
        displayName: role,
        role,
        passwordHash: hash,
      });
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: CSRF,
        payload: { username: `u-${role}`, password: PW },
      });
      const cookie = ([] as string[])
        .concat(res.headers['set-cookie'] as string[])
        .find((x) => x?.startsWith(`${SESSION_COOKIE}=`));
      tokens[role] = (cookie as string).split(';')[0].slice(SESSION_COOKIE.length + 1);
    }
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  it('GET returns all-null settings for a device that never had any, 404 for an unknown device', async () => {
    const r = await call('GET', '/devices/mtr-10/settings', 'viewer');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({
      deviceId: 'mtr-10',
      ratedCurrentA: null,
      nominalVoltageV: null,
      ratedKva: null,
      wiring: null,
      maxKw: null,
      ctPrimaryA: null,
      lineVoltageV: null,
      effectiveMaxKw: 5000,
      maxKwSource: 'default',
      updatedAt: null,
      updatedBy: null,
    });
    expect((await call('GET', '/devices/nope/settings', 'viewer')).statusCode).toBe(404);
  });

  it('role matrix: viewer and operator cannot write, engineer and admin can', async () => {
    for (const role of ['viewer', 'operator']) {
      expect(
        (await call('PUT', '/devices/mtr-10/settings', role, { ratedKva: 630 })).statusCode,
      ).toBe(403);
    }
    for (const role of ['engineer', 'admin']) {
      expect(
        (await call('PUT', '/devices/mtr-10/settings', role, { ratedKva: 630 })).statusCode,
      ).toBe(200);
    }
    // every role can read
    for (const role of ['viewer', 'operator', 'engineer', 'admin']) {
      expect((await call('GET', '/devices/mtr-10/settings', role)).statusCode).toBe(200);
    }
  });

  it('wiring: set to 3, read back, stored as {"v": 3}, cleared with null; 5 is a 400', async () => {
    const a = await call('PUT', '/devices/mtr-10/settings', 'engineer', { wiring: 3 });
    expect(a.statusCode).toBe(200);
    expect(a.json()).toMatchObject({ wiring: 3 });
    expect((await call('GET', '/devices/mtr-10/settings', 'viewer')).json()).toMatchObject({
      wiring: 3,
    });
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      expect(
        (
          await c.query(
            `SELECT value FROM app.device_setting WHERE device_id = 'mtr-10' AND key = 'wiring'`,
          )
        ).rows,
      ).toEqual([{ value: { v: 3 } }]);
      // the database refuses any other wiring value
      await expect(
        c.query(
          `INSERT INTO app.device_setting (device_id, key, value) VALUES ('mtr-10', 'wiring', '{"v": 5}')`,
        ),
      ).rejects.toThrow();
    } finally {
      await c.end();
    }
    expect(
      (await call('PUT', '/devices/mtr-10/settings', 'engineer', { wiring: 5 })).statusCode,
    ).toBe(400);
    const d = await call('PUT', '/devices/mtr-10/settings', 'engineer', { wiring: null });
    expect(d.json()).toMatchObject({ wiring: null });
  });

  it('PUT merges, clears with null and stores {"v": n}', async () => {
    const a = await call('PUT', '/devices/mtr-11/settings', 'engineer', {
      ratedCurrentA: 400,
      nominalVoltageV: 230,
    });
    expect(a.statusCode).toBe(200);
    expect(a.json()).toMatchObject({
      deviceId: 'mtr-11',
      ratedCurrentA: 400,
      nominalVoltageV: 230,
      ratedKva: null,
    });
    expect(a.json().updatedAt).toEqual(expect.any(String));
    const b = await call('PUT', '/devices/mtr-11/settings', 'engineer', {
      ratedCurrentA: null,
      ratedKva: 250.5,
    });
    expect(b.json()).toMatchObject({ ratedCurrentA: null, nominalVoltageV: 230, ratedKva: 250.5 });
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      const rows = await c.query(
        `SELECT key, value FROM app.device_setting WHERE device_id = 'mtr-11' ORDER BY key`,
      );
      expect(rows.rows).toEqual([
        { key: 'nominal_voltage_v', value: { v: 230 } },
        { key: 'rated_kva', value: { v: 250.5 } },
      ]);
    } finally {
      await c.end();
    }
    expect((await call('GET', '/devices/mtr-11/settings', 'viewer')).json()).toMatchObject({
      ratedCurrentA: null,
      nominalVoltageV: 230,
      ratedKva: 250.5,
    });
  });

  /** The limit in force for the guard: the newest energy_guard_limit row (migration 0029). */
  const dbLimit = async (deviceId: string) => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      const r = await c.query(
        `SELECT max_kw, source FROM public.energy_guard_limit
          WHERE device_id = $1 ORDER BY effective_from DESC LIMIT 1`,
        [deviceId],
      );
      return { kw: Number(r.rows[0].max_kw), source: r.rows[0].source as string };
    } finally {
      await c.end();
    }
  };

  // Needs migration 0029 (max_kw, ct_primary_a, line_voltage_v in the key check).
  it('Max kW, CT primary, line voltage: rights, stored keys, effective limit, audit, clearing', async () => {
    const url = '/devices/mtr-12/settings';
    // a meter of its own, so the rows and audit entries of the other tests stay as they expect
    const add = new Client({ connectionString: fixture.dsn });
    await add.connect();
    await add.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ('mtr-12', 's1', 'Meter 12', 'generic', 13, 'tcp1', true)`,
    );
    await add.end();
    expect(await dbLimit('mtr-12')).toEqual({ kw: 5000, source: 'default' });
    for (const role of ['viewer', 'operator']) {
      expect((await call('PUT', url, role, { maxKw: 90 })).statusCode).toBe(403);
    }
    const a = await call('PUT', url, 'engineer', { ctPrimaryA: 800, lineVoltageV: 400 });
    expect(a.statusCode).toBe(200);
    expect(a.json()).toMatchObject({ maxKw: null, maxKwSource: 'derived' });
    expect(Math.round(a.json().effectiveMaxKw)).toBe(554);
    // the database derives the same limit from the same CT and voltage
    expect((await dbLimit('mtr-12')).source).toBe('derived');
    expect((await dbLimit('mtr-12')).kw).toBeCloseTo(a.json().effectiveMaxKw, 9);
    const b = await call('PUT', url, 'admin', { maxKw: 600 });
    expect(await dbLimit('mtr-12')).toEqual({ kw: 600, source: 'entered' });
    expect(b.json()).toMatchObject({ maxKw: 600, effectiveMaxKw: 600, maxKwSource: 'entered' });
    for (const bad of [
      { maxKw: 0 },
      { maxKw: 100001 },
      { ctPrimaryA: -1 },
      { lineVoltageV: '400' },
    ]) {
      expect((await call('PUT', url, 'engineer', bad)).statusCode).toBe(400);
    }
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      const rows = await c.query(
        `SELECT key, value FROM app.device_setting WHERE device_id = 'mtr-12' ORDER BY key`,
      );
      expect(rows.rows).toEqual([
        { key: 'ct_primary_a', value: { v: 800 } },
        { key: 'line_voltage_v', value: { v: 400 } },
        { key: 'max_kw', value: { v: 600 } },
      ]);
      const audit = await c.query(
        `SELECT actor_name, detail FROM app.audit_event
          WHERE action = 'device_settings_update' AND target_id = 'mtr-12' ORDER BY actor_name`,
      );
      expect(audit.rows).toEqual([
        { actor_name: 'u-admin', detail: { max_kw: 600 } },
        { actor_name: 'u-engineer', detail: { ct_primary_a: 800, line_voltage_v: 400 } },
      ]);
    } finally {
      await c.end();
    }
    const d = await call('PUT', url, 'engineer', { maxKw: null });
    expect(d.json()).toMatchObject({ maxKw: null, maxKwSource: 'derived' });
    expect((await dbLimit('mtr-12')).kw).toBeCloseTo(d.json().effectiveMaxKw, 9);
    // the audit log says who cleared it, too
    const log = await call('GET', '/audit?action=device_settings_update&targetId=mtr-12', 'admin');
    expect(log.statusCode).toBe(200);
    const events = log.json().events as { actorName: string; detail: Record<string, unknown> }[];
    expect(events.filter((e) => e.detail.max_kw === null).map((e) => e.actorName)).toEqual([
      'u-engineer',
    ]);
  });

  it('PUT writes a device_settings_update audit row naming the changed keys', async () => {
    await call('PUT', '/devices/empty-1/settings', 'admin', { ratedCurrentA: 1000 });
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      const rows = await c.query(
        `SELECT actor_name, target_type, target_id, detail FROM app.audit_event
          WHERE action = 'device_settings_update' AND target_id = 'empty-1'`,
      );
      expect(rows.rows).toEqual([
        {
          actor_name: 'u-admin',
          target_type: 'device',
          target_id: 'empty-1',
          detail: { rated_current_a: 1000 },
        },
      ]);
    } finally {
      await c.end();
    }
  });

  it('PUT answers 400 for bad values and leaves the data alone; 404 for an unknown device', async () => {
    for (const bad of [
      {},
      { ratedCurrentA: 0 },
      { ratedCurrentA: -1 },
      { ratedCurrentA: '5' },
      { ratedKva: 1e12 },
      { colour: 'red' },
    ]) {
      expect((await call('PUT', '/devices/mtr-10/settings', 'engineer', bad)).statusCode).toBe(400);
    }
    expect(
      (await call('PUT', '/devices/nope/settings', 'engineer', { ratedKva: 5 })).statusCode,
    ).toBe(404);
    expect((await call('GET', '/devices/mtr-10/settings', 'viewer')).json().ratedKva).toBe(630);
  });

  it('the database CHECK rejects a non-positive value and an unknown key even around the API', async () => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await expect(
        c.query(
          `INSERT INTO app.device_setting (device_id, key, value) VALUES ('mtr-10', 'rated_kva', '{"v": 0}')`,
        ),
      ).rejects.toThrow(/device_setting_value_check/);
      await expect(
        c.query(
          `INSERT INTO app.device_setting (device_id, key, value) VALUES ('mtr-10', 'bogus', '{"v": 1}')`,
        ),
      ).rejects.toThrow(/device_setting_key_check/);
    } finally {
      await c.end();
    }
  });
});
