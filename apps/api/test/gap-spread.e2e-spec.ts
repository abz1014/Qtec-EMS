import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';
import { setRates, type Send } from './tariff-save';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const CSRF = { [CSRF_HEADER]: CSRF_VALUE };
const TARIFF = {
  schemaVersion: 1,
  currency: 'PKR',
  peakWindows: [{ startHour: 18, endHour: 22 }],
  peakRatePerKwh: 41,
  offPeakRatePerKwh: 32,
  mdiRatePerKw: 1250,
  fixedChargePerMonth: 150000,
};
// One PKT day: 2026-11-10 00:00 +05:00 = 2026-11-09T19:00Z. 1 kWh every minute, 60 kWh every hour.
const FROM = '2026-11-10T00:00:00+05:00';
const TO = '2026-11-11T00:00:00+05:00';
const q = (extra = '') =>
  `/cost?from=${encodeURIComponent(FROM)}&to=${encodeURIComponent(TO)}${extra}`;

const node = (
  id: string,
  parentId: string | null,
  kind: string,
  extra: Record<string, unknown> = {},
) => ({
  id,
  parentId,
  kind,
  name: `Name ${id}`,
  ...extra,
});

describe('gap energy is spread evenly per minute (C-2, OD-03)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let token = '';

  const sql = async (text: string) => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(text);
    } finally {
      await c.end();
    }
  };
  /** Recompute the day's energy and rebuild the rollups, as the jobs do. */
  const recompute = async () => {
    await sql(`DELETE FROM energy_1m`);
    await sql(
      `SELECT ems_compute_energy('2026-11-09T00:00:00Z'::timestamptz, '2026-11-12T00:00:00Z'::timestamptz)`,
    );
    for (const cagg of ['energy_1h', 'energy_1d']) {
      await sql(
        `CALL refresh_continuous_aggregate('${cagg}', '2026-11-01T00:00:00Z'::timestamptz, '2026-11-20T00:00:00Z'::timestamptz)`,
      );
    }
  };
  const cost = async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1${q()}`,
      headers: { cookie: `${SESSION_COOKIE}=${token}` },
    });
    return JSON.parse(res.body) as {
      peakKwh: number;
      offpeakKwh: number;
      warnings: string[];
      totals: { total: number };
    };
  };

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    await sql(
      `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    await sql(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ('g-main', 's1', 'Gap main', 'generic', 70, 'tcp1', true)`,
    );
    await sql(
      `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ('g-main', 'e_act_del', 'Wh', true)`,
    );
    // 1 kWh every minute for the whole PKT day, except the readings of 17:56 to 18:04 (the 17:55 and 18:05 readings
    // are there): a gap of 10 minute slots that holds 10 kWh and crosses the 18:00 peak start
    await sql(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT TIMESTAMPTZ '2026-11-09T19:00:00Z' + i * INTERVAL '1 minute', t.id, 1000000 + 1000 * i, 0
         FROM generate_series(0, 1440) AS i
         CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'g-main' AND key = 'e_act_del') t
        WHERE i NOT BETWEEN 1076 AND 1084`,
    );
    // a second meter with a gap of exactly 8 days (more than 7): 11,520 kWh of it must be in no bucket
    await sql(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ('g-long', 's1', 'Gap long', 'generic', 71, 'tcp1', true)`,
    );
    await sql(
      `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ('g-long', 'e_act_del', 'Wh', true)`,
    );
    await sql(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT TIMESTAMPTZ '2026-11-01T00:00:10Z' + i * INTERVAL '1 minute', t.id, 1000000 + 1000 * i, 0
         FROM generate_series(0, 1440) AS i
         CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'g-long' AND key = 'e_act_del') t`,
    );
    await sql(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT TIMESTAMPTZ '2026-11-10T00:00:10Z' + i * INTERVAL '1 minute', t.id, 13960000 + 1000 * i, 0
         FROM generate_series(0, 1439) AS i
         CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'g-long' AND key = 'e_act_del') t`,
    );
    // the migration sets effective_from to its own time; this data is older, so move it back
    await sql(`UPDATE ems_gap_spread_setting SET enabled = true, effective_from = '2000-01-01+00'`);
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
    const headers = {
      ...CSRF,
      cookie: `${SESSION_COOKIE}=${token}`,
      'content-type': 'application/json',
    };
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: { ...headers, 'if-match': '0' },
      payload: JSON.stringify({
        siteId: 's1',
        nodes: [
          node('plant', null, 'site'),
          node('main', 'plant', 'meter', { deviceId: 'g-main', isTotal: true }),
          node('long', 'plant', 'meter', { deviceId: 'g-long' }),
        ],
      }),
    });
    expect(put.statusCode).toBe(200);
    const send: Send = async (method, url, body) => {
      const res = await app.inject({
        method,
        url: `/api/v1${url}`,
        headers: body === undefined ? { cookie: headers.cookie } : headers,
        ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
      });
      return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
    };
    await setRates(send, { ...TARIFF, mdiRatePerKw: 0, fixedChargePerMonth: 0 });
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  it('spreading on: the 10 kWh of the gap go 5 to the last off-peak minutes and 5 to the first peak minutes', async () => {
    await recompute();
    const r = await cost();
    // a day of 1 kWh per minute: 18:00 to 22:00 is 240 kWh, the other 20 hours 1200 kWh, gap or no gap
    expect(r.peakKwh).toBeCloseTo(240, 6);
    expect(r.offpeakKwh).toBeCloseTo(1200, 6);
    expect(r.totals.total).toBeCloseTo(240 * 41 + 1200 * 32, 3);
  });

  it('spreading off: today, the whole gap sits in the 17:55 minute and 5 kWh are priced off-peak that belong to peak', async () => {
    await sql(`UPDATE ems_gap_spread_setting SET enabled = false`);
    await recompute();
    const r = await cost();
    expect(r.peakKwh).toBeCloseTo(235, 6);
    expect(r.offpeakKwh).toBeCloseTo(1205, 6);
  });

  it('a gap over 7 days is in no bucket: shown beside the total, never priced (owner answer 172)', async () => {
    await sql(`UPDATE ems_gap_spread_setting SET enabled = true`);
    await recompute();
    const get = async (url: string) =>
      JSON.parse(
        (
          await app.inject({
            method: 'GET',
            url: `/api/v1${url}`,
            headers: { cookie: `${SESSION_COOKIE}=${token}` },
          })
        ).body,
      );
    const win = `from=${encodeURIComponent(FROM)}&to=${encodeURIComponent(TO)}&tagKey=e_act_del&grain=day`;
    const r = await get(`/energy/nodes?${win}&deviceId=g-long`);
    const dev = r.devices[0];
    expect(dev.unallocated).toBeCloseTo(11520, 6); // 8 days x 1440 min x 1 kWh
    // the buckets and the total hold only the day after the gap, not the gap
    expect(dev.total).toBeLessThan(1500);
    // a window that does not contain the end of the gap does not show it
    const early = await get(
      `/energy/nodes?from=${encodeURIComponent('2026-11-01T00:00:00Z')}&to=${encodeURIComponent('2026-11-05T00:00:00Z')}&tagKey=e_act_del&grain=day&deviceId=g-long`,
    );
    expect(early.devices[0].unallocated).toBeUndefined();
    // cost leaves it out and says so next to the cost
    const c = await get(`${q('&nodeIds=long')}`);
    expect(c.warnings.join(' ')).toContain('Unallocated energy: 11,520 kWh (not priced)');
    expect(c.peakKwh + c.offpeakKwh).toBeLessThan(1500);
    // the plain energy answer (dashboards, KPI, Site now) carries it per meter in kWh, and the reports can read it
    const plain = await get(
      `/energy?deviceId=g-long&tagKey=e_act_del&from=${encodeURIComponent(FROM)}&to=${encodeURIComponent(TO)}&grain=day`,
    );
    expect(plain.tags[0].unallocatedKwh).toBeCloseTo(11520, 6);
    const plainEarly = await get(
      `/energy?deviceId=g-long&tagKey=e_act_del&from=${encodeURIComponent('2026-11-01T00:00:00Z')}&to=${encodeURIComponent('2026-11-05T00:00:00Z')}&grain=day`,
    );
    expect(plainEarly.tags[0].unallocatedKwh).toBeUndefined();
    // the site node (Total meter g-main) has none
    const site = await get(`/energy/nodes?${win}`);
    expect(site.nodes.find((n: { nodeId: string }) => n.nodeId === 'long').unallocated).toBeCloseTo(
      11520,
      6,
    );
  });
});
