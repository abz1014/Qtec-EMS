import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';
import { setRates } from './tariff-save';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/*
 * C-7 golden test: a custom window longer than 62 days that starts off the hour (10:30 site time).
 *
 * The meter adds 1000 Wh every minute = 60 kWh in every hour. Window: 100 days, from 2026-01-01 10:30 to
 * 2026-04-11 10:30 (site time, +05:00). The cost counts the whole hours whose start lies in [from, to):
 * 11:00 on day 1 up to 10:00 on day 101, which is 100 days x 24 h = 2400 hours (the part hour 10:00 on
 * day 1 starts before the window and is not counted).
 *
 *   energy  = 2400 h x 60 kWh                           = 144 000 kWh
 *   peak    = 18:00-22:00 = 4 h/day x 100 days = 400 h  x 60 = 24 000 kWh x 41 PKR =   984 000
 *   offpeak = 2000 h x 60                               = 120 000 kWh x 32 PKR    = 3 840 000
 *   total   = 984 000 + 3 840 000                                                 = 4 824 000 PKR
 *
 * The 62 day chunk edge is at 2026-03-04 10:30 (from + 62 days). Before the fix both chunks returned the hour
 * 10:00 of that day, so offpeak was 120 060 kWh and the total 4 825 920 PKR (60 kWh x 32 too much).
 */
const TARIFF = {
  schemaVersion: 1,
  currency: 'PKR',
  peakWindows: [{ startHour: 18, endHour: 22 }],
  peakRatePerKwh: 41,
  offPeakRatePerKwh: 32,
  mdiRatePerKw: null,
  fixedChargePerMonth: null,
};
const FROM = '2026-01-01T10:30:00+05:00';
const TO = '2026-04-11T10:30:00+05:00';
const CSRF = { [CSRF_HEADER]: CSRF_VALUE };

describe('cost chunk edges e2e (C-7)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let token = '';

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
         VALUES ('k-main', 's1', 'Chunk main', 'generic', 70, 'tcp1', true)`,
      );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ('k-main', 'e_act_del', 'Wh', true)`,
      );
      // one reading a minute from 2026-01-01 03:00Z (08:00 site) to 2026-04-11 08:00Z, +1000 Wh each minute
      await c.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT TIMESTAMPTZ '2026-01-01T03:00:00Z' + i * INTERVAL '1 minute', t.id, 1000000 + 1000 * i, 0
           FROM generate_series(0, 100 * 1440 + 5 * 60) AS i
           CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'k-main' AND key = 'e_act_del') t`,
      );
      // Short series for the warning tests: one reading a minute from 2026-02-09 08:00 site for 4 days, each
      // with the same +1000 Wh a minute. k-head misses 10 minutes inside the hour 10:00-11:00 of 2026-02-10
      // (the hour that holds a 10:30 start); k-mid misses 10 minutes at 03:10 on 2026-02-11 (inside the window).
      for (const [id, hole] of [
        ['k-head', [1565, 1575]],
        ['k-mid', [2590, 2600]],
      ] as const) {
        await c.query(
          `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
           VALUES ($1, 's1', $1, 'generic', 71, 'tcp1', true)`,
          [id],
        );
        await c.query(
          `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ($1, 'e_act_del', 'Wh', true)`,
          [id],
        );
        await c.query(
          `INSERT INTO counter_reading (time, tag_id, value, quality)
           SELECT TIMESTAMPTZ '2026-02-09T03:00:00Z' + i * INTERVAL '1 minute', t.id, 1000000 + 1000 * i, 0
             FROM generate_series(0, 4 * 1440) AS i
             CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = $1 AND key = 'e_act_del') t
            WHERE i NOT BETWEEN $2 AND $3`,
          [id, hole[0], hole[1]],
        );
      }
      await c.query(
        `SELECT ems_compute_energy('2026-01-01T00:00:00Z'::timestamptz, '2026-04-13T00:00:00Z'::timestamptz)`,
      );
      for (const cagg of ['energy_1h', 'energy_1d']) {
        await c.query(
          `CALL refresh_continuous_aggregate('${cagg}', '2025-12-25T00:00:00Z'::timestamptz, '2026-04-20T00:00:00Z'::timestamptz)`,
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
    const u = await app
      .get(UserRepository)
      .create({ username: 'u-admin', displayName: 'admin', role: 'admin', passwordHash: '!' });
    token = randomBytes(32).toString('base64url');
    await app.get(SessionRepository).create({
      tokenHash: hashToken(token),
      userId: u.id,
      expiresAt: new Date(Date.now() + 3_600_000),
      ip: null,
      userAgent: null,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 300000);

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  const call = async (
    method: 'GET' | 'PUT' | 'POST',
    url: string,
    body?: unknown,
    ifMatch?: string,
  ) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...CSRF,
        cookie: `${SESSION_COOKIE}=${token}`,
        ...(ifMatch === undefined ? {} : { 'if-match': ifMatch }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : null) as any };
  };

  it('a 100 day window starting at 10:30 counts every hour once (kWh and cost)', async () => {
    await setRates(call, TARIFF);
    const h = await call(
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
            deviceId: 'k-main',
            isTotal: true,
          },
          { id: 'head', parentId: 'plant', kind: 'meter', name: 'Head', deviceId: 'k-head' },
          { id: 'mid', parentId: 'plant', kind: 'meter', name: 'Mid', deviceId: 'k-mid' },
        ],
      },
      '0',
    );
    expect(h.status).toBe(200);
    const r = await call(
      'GET',
      `/cost?from=${encodeURIComponent(FROM)}&to=${encodeURIComponent(TO)}`,
    );
    expect(r.status).toBe(200);
    expect(r.body.peakKwh).toBeCloseTo(24000, 3);
    expect(r.body.offpeakKwh).toBeCloseTo(120000, 3);
    expect(r.body.totals.peak).toBeCloseTo(984000, 1);
    expect(r.body.totals.offpeak).toBeCloseTo(3840000, 1);
    expect(r.body.totals.total).toBeCloseTo(4824000, 1);
  });

  /*
   * C-7 follow-up: a window that starts (or ends) off the hour must not warn when its data is complete.
   * Window 2026-02-10 10:30 to 2026-02-11 10:30 site time: the cost counts the 24 whole hours 11:00 to 10:00.
   */
  const SHORT_FROM = '2026-02-10T10:30:00+05:00';
  const SHORT_TO = '2026-02-11T10:30:00+05:00';
  const INCOMPLETE = 'Energy data is incomplete for part of the period';
  const shortCost = (nodeId: string) =>
    call(
      'GET',
      `/cost?from=${encodeURIComponent(SHORT_FROM)}&to=${encodeURIComponent(SHORT_TO)}&nodeIds=${nodeId}`,
    );

  it('complete data in an off-hour window gives no incomplete warning', async () => {
    const r = await shortCost('main');
    expect(r.status).toBe(200);
    expect(r.body.warnings).not.toContain(INCOMPLETE);
    expect(r.body.peakKwh + r.body.offpeakKwh).toBeCloseTo(24 * 60, 3);
  });

  it('a gap only in the part hour before the start does not warn (that hour is not counted)', async () => {
    const r = await shortCost('head');
    expect(r.status).toBe(200);
    expect(r.body.warnings).not.toContain(INCOMPLETE);
    expect(r.body.peakKwh + r.body.offpeakKwh).toBeCloseTo(24 * 60, 3);
  });

  it('a real gap inside the window still warns', async () => {
    const r = await shortCost('mid');
    expect(r.status).toBe(200);
    expect(r.body.warnings).toContain(INCOMPLETE);
  });

  it('DB-L1 (current behaviour, owner decision pending): the report path counts the part hour at an off-hour start, the cost does not', async () => {
    const e = await call(
      'GET',
      `/energy/nodes?deviceId=k-main&grain=hour&from=${encodeURIComponent(SHORT_FROM)}&to=${encodeURIComponent(SHORT_TO)}`,
    );
    expect(e.status).toBe(200);
    const reportKwh = (e.body.devices[0].series as { energyKwh: number }[]).reduce(
      (a, b) => a + b.energyKwh,
      0,
    );
    // hours 10:00 (part hour, whole 60 kWh) to 10:00 next day = 25 hours; the cost has the 24 whole hours.
    // If the owner aligns the reports to the cost, change 25 to 24 here.
    expect(reportKwh).toBeCloseTo(25 * 60, 3);
    const c = await shortCost('main');
    expect(c.body.peakKwh + c.body.offpeakKwh).toBeCloseTo(24 * 60, 3);
  });
});
