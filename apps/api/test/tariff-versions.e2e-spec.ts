import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, ROLES, Role, SESSION_COOKIE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { AuditRepository, SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';

/**
 * Tariff versions (C-3, OD-06) against PostgreSQL. One site meter delivers 60 kWh in every hour of 2026-11-10 (site
 * time). Version A (from the beginning): off-peak 10, peak 20, peak 18:00-22:00. Version B: off-peak 12, peak 30,
 * peak 17:00-21:00. No MDI or fixed charge, so every number is energy and can be checked by hand:
 *   A alone, the day:                 4 peak h x 60 x 20 + 20 off h x 60 x 10 = 4800 + 12000 = 16800
 *   A until 12:00, B from 12:00:      12 off h x 60 x 10 = 7200 | B: 4 peak h x 60 x 30 = 7200, 8 off h x 60 x 12 = 5760
 *                                     total 7200 + 7200 + 5760 = 20160
 */
const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const CSRF = { [CSRF_HEADER]: CSRF_VALUE };
const A = {
  schemaVersion: 1,
  currency: 'PKR',
  peakWindows: [{ startHour: 18, endHour: 22 }],
  peakRatePerKwh: 20,
  offPeakRatePerKwh: 10,
  mdiRatePerKw: null,
  fixedChargePerMonth: null,
};
const B = {
  ...A,
  peakWindows: [{ startHour: 17, endHour: 21 }],
  peakRatePerKwh: 30,
  offPeakRatePerKwh: 12,
};
const FROM = '2026-11-10T00:00:00+05:00';
const TO = '2026-11-11T00:00:00+05:00';
const COST = `/cost?from=${encodeURIComponent(FROM)}&to=${encodeURIComponent(TO)}`;

describe('tariff versions e2e (PostgreSQL)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  const tokens = new Map<string, string>();

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(
        `SELECT alter_job(job_id, scheduled => false)
           FROM timescaledb_information.jobs WHERE job_id >= 1000`,
      );
      await c.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ('v-main', 's1', 'Version main', 'generic', 70, 'tcp1', true)`,
      );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ('v-main', 'e_act_del', 'Wh', true)`,
      );
      await c.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT TIMESTAMPTZ '2026-11-09T19:00:00Z' + i * INTERVAL '1 minute', t.id, 1000000 + 1000 * i, 0
           FROM generate_series(0, 1440) AS i
           CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'v-main' AND key = 'e_act_del') t`,
      );
      await c.query(
        `SELECT ems_compute_energy('2026-11-09T00:00:00Z'::timestamptz, '2026-11-12T00:00:00Z'::timestamptz)`,
      );
      for (const cagg of ['energy_1h', 'energy_1d']) {
        await c.query(
          `CALL refresh_continuous_aggregate('${cagg}', '2026-11-01T00:00:00Z'::timestamptz, '2026-11-20T00:00:00Z'::timestamptz)`,
        );
      }
    } finally {
      await c.end();
    }
    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'on',
      liveUrl: undefined,
      weatherEnabled: false,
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
    const put = await call(
      'admin',
      'PUT',
      '/hierarchy',
      {
        siteId: 's1',
        nodes: [
          { id: 'plant', parentId: null, kind: 'site', name: 'Plant' },
          {
            id: 'main',
            parentId: 'plant',
            kind: 'meter',
            name: 'Main',
            deviceId: 'v-main',
            isTotal: true,
          },
        ],
      },
      { 'if-match': '0' },
    );
    expect(put.status).toBe(200);
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  const call = async (
    who: Role | null,
    method: 'GET' | 'PUT' | 'POST' | 'DELETE',
    url: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...CSRF,
        ...extraHeaders,
        ...(who ? { cookie: `${SESSION_COOKIE}=${tokens.get(who)}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : null) as any };
  };
  const total = async () => (await call('viewer', 'GET', COST)).body.totals.total as number;

  let bId = '';
  let firstId = '';

  it('requires a session', async () => {
    expect((await call(null, 'GET', '/cost/tariff/versions')).status).toBe(401);
    expect((await call(null, 'POST', '/cost/tariff/versions', { tariff: A })).status).toBe(401);
  });

  it('starts with no versions and the empty tariff', async () => {
    const r = await call('viewer', 'GET', '/cost/tariff/versions');
    expect(r.status).toBe(200);
    expect(r.body.versions).toEqual([]);
    expect((await call('viewer', 'GET', COST)).body.configured).toBe(false);
  });

  it('only an admin may add a version', async () => {
    for (const role of ['viewer', 'operator', 'engineer'] as const) {
      expect((await call(role, 'POST', '/cost/tariff/versions', { tariff: A })).status).toBe(403);
    }
  });

  it('the first version is from the beginning; the cost is version A alone (16800)', async () => {
    const r = await call('admin', 'POST', '/cost/tariff/versions', { tariff: A });
    expect(r.status).toBe(201);
    expect(r.body.effectiveFrom).toBeNull();
    firstId = r.body.id;
    expect(await total()).toBe(16800);
    const list = await call('viewer', 'GET', '/cost/tariff/versions');
    expect(list.body.versions).toHaveLength(1);
    expect(list.body.versions[0]).toMatchObject({
      id: firstId,
      inForce: true,
      effectiveFrom: null,
    });
  });

  it('a new version needs a start; a start must be on a whole hour; the same start twice is 409', async () => {
    expect((await call('admin', 'POST', '/cost/tariff/versions', { tariff: B })).status).toBe(400);
    expect(
      (
        await call('admin', 'POST', '/cost/tariff/versions', {
          effectiveFrom: '2026-11-11T00:30:00+05:00',
          tariff: B,
        })
      ).status,
    ).toBe(400);
    expect(
      (await call('admin', 'POST', '/cost/tariff/versions', { effectiveFrom: 'soon', tariff: B }))
        .status,
    ).toBe(400);
    const ok = await call('admin', 'POST', '/cost/tariff/versions', {
      effectiveFrom: '2026-11-11',
      tariff: B,
    });
    expect(ok.status).toBe(201);
    expect(ok.body.effectiveFrom).toBe('2026-11-11T00:00:00+05:00');
    bId = ok.body.id;
    expect(
      (
        await call('admin', 'POST', '/cost/tariff/versions', {
          effectiveFrom: '2026-11-11T00:00:00+05:00',
          tariff: B,
        })
      ).status,
    ).toBe(409);
  });

  it('a period entirely before the change is unchanged (16800)', async () => {
    expect(await total()).toBe(16800);
  });

  it('moving B to 12:00 on the day splits it: 7200 + 7200 + 5760 = 20160', async () => {
    const r = await call('admin', 'PUT', `/cost/tariff/versions/${bId}`, {
      effectiveFrom: '2026-11-10T12:00:00+05:00',
      tariff: B,
    });
    expect(r.status).toBe(200);
    const day = (await call('viewer', 'GET', COST)).body;
    expect(day.totals.offpeak).toBe(7200 + 5760);
    expect(day.totals.peak).toBe(7200);
    expect(day.totals.total).toBe(20160);
    expect(day.peakKwh).toBe(240);
    expect(day.offpeakKwh).toBe(1200);
  });

  it('lists the versions in order and marks the one in force; GET /cost/tariff is that version', async () => {
    const list = await call('viewer', 'GET', '/cost/tariff/versions');
    expect(list.body.versions.map((v: { id: string }) => v.id)).toEqual([firstId, bId]);
    expect(list.body.versions.map((v: { inForce: boolean }) => v.inForce)).toEqual([false, true]);
    expect((await call('viewer', 'GET', '/cost/tariff')).body).toEqual(B);
  });

  it('with two versions the old single-tariff save is refused; editing is by version', async () => {
    expect((await call('engineer', 'PUT', '/cost/tariff', A)).status).toBe(409);
    expect(
      (
        await call('engineer', 'PUT', `/cost/tariff/versions/${bId}`, {
          effectiveFrom: '2026-11-12',
          tariff: B,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call('admin', 'PUT', '/cost/tariff/versions/nope', {
          effectiveFrom: '2026-11-12',
          tariff: B,
        })
      ).status,
    ).toBe(404);
  });

  it('every change is audited with who, old and new values', async () => {
    const audit = await app.get(AuditRepository).list({ limit: 100 });
    const create = audit.filter((a) => a.action === 'tariff_version_create');
    expect(create).toHaveLength(2);
    expect(create.every((a) => a.actorName === 'u-admin')).toBe(true);
    const upd = audit.find((a) => a.action === 'tariff_version_update');
    expect(upd?.targetId).toBe(bId);
    expect(upd?.detail).toMatchObject({
      before: { effectiveFrom: '2026-11-11T00:00:00+05:00', tariff: { offPeakRatePerKwh: 12 } },
      after: { effectiveFrom: '2026-11-10T12:00:00+05:00', tariff: { offPeakRatePerKwh: 12 } },
    });
  });

  it('the first version cannot be deleted; deleting B restores 16800 and is audited', async () => {
    expect((await call('admin', 'DELETE', `/cost/tariff/versions/${firstId}`)).status).toBe(409);
    expect((await call('engineer', 'DELETE', `/cost/tariff/versions/${bId}`)).status).toBe(403);
    expect((await call('admin', 'DELETE', `/cost/tariff/versions/${bId}`)).status).toBe(204);
    expect(await total()).toBe(16800);
    const audit = await app.get(AuditRepository).list({ limit: 100 });
    expect(audit.filter((a) => a.action === 'tariff_version_delete')).toHaveLength(1);
  });
});
