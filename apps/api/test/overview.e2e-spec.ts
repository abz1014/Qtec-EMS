import { resolve } from 'node:path';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { SITE_TIMEZONE, productionDayAt, startOfSiteDay } from '@qtech-ems/contracts';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/**
 * The wall clock of this suite is one fixed instant (`anchor`): JS `Date` is frozen to it and every
 * seeded timestamp is derived from it, so the DB's now() never enters the assertions. By default the
 * anchor is the real current time; OVERVIEW_TEST_NOW_PKT=HH:MM[:SS] pins it to that PKT time of
 * the current Karachi calendar day (to prove the spec at any time of day, e.g. 00:00:30 or 23:59:30).
 */
function resolveAnchor(): Date {
  const real = new Date();
  const pin = process.env.OVERVIEW_TEST_NOW_PKT;
  if (!pin) return real;
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(pin);
  if (!m) throw new Error(`OVERVIEW_TEST_NOW_PKT must be HH:MM[:SS], got "${pin}"`);
  return new Date(
    startOfSiteDay(real.getTime()) + ((+m[1] * 60 + +m[2]) * 60 + +(m[3] ?? 0)) * 1000,
  );
}

describe('overview / latest / static web e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let expectedKwh: number | null;
  const anchor = resolveAnchor();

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
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled) VALUES
           ('ov-1', 's1', 'Overview 1', 'generic', 31, 'tcp1', true),
           ('ov-2', 's1', 'Overview 2', 'generic', 32, 'tcp1', true)`,
      );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES
           ('ov-1', 'p_total', 'W', false),
           ('ov-1', 'e_act_del', 'Wh', true),
           ('ov-2', 'p_total', 'W', false)`,
      );
      // ov-1: older good sample, then a newer good one; ov-2: only an old failed sample.
      await c.query(
        `INSERT INTO sample (time, tag_id, value, quality)
         SELECT $1::timestamptz - x.age, t.id, x.v, x.q
           FROM (VALUES ('ov-1', INTERVAL '60 seconds', 1000.0, 0),
                        ('ov-1', INTERVAL '2 seconds', 1500.0, 0),
                        ('ov-2', INTERVAL '2 seconds', NULL, 2)) AS x(dev, age, v, q)
           JOIN tag t ON t.device_id = x.dev AND t.key = 'p_total'`,
        [anchor.toISOString()],
      );
      // Counter: k readings at dayStart + 0..k-1 minutes (+1000 Wh each), all inside the current production
      // day and at least 2 minutes before the anchor, plus one reading at dayStart - 1 min (yesterday, so
      // its interval belongs to yesterday and the device always has a latest e_act_del, even at k = 0).
      // Every reading is one minute after the one before: a longer gap would be spread over its minutes by the gap
      // rule (0021) once it ends after that rule's start, which would make the sum depend on the database clock.
      // the production day (06:00 to 06:00 site time, F-1): the default calendar of the fixture site
      const dayStart = new Date(productionDayAt([], SITE_TIMEZONE, anchor.getTime()).start);
      const minutesSinceDayStart = Math.floor((anchor.getTime() - dayStart.getTime()) / 60_000);
      const k = Math.max(0, Math.min(60, minutesSinceDayStart - 2));
      await c.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT $1::timestamptz + make_interval(mins => i - 1),
                tg.id, 5000 + 1000 * (i - 1), 0
           FROM generate_series(0, $2::int) AS i
           CROSS JOIN (SELECT id FROM tag WHERE device_id = 'ov-1' AND key = 'e_act_del') tg`,
        [dayStart.toISOString(), k],
      );
      const dayEnd = new Date(dayStart.getTime() + 86_400_000);
      await c.query(
        `SELECT ems_compute_energy($1::timestamptz - INTERVAL '1 day', $2::timestamptz)`,
        [dayStart.toISOString(), dayEnd.toISOString()],
      );
      // CALL cannot take bind parameters; the values are ISO instants we generate ourselves.
      const from = new Date(dayStart.getTime() - 86_400_000).toISOString();
      const to = new Date(dayEnd.getTime() + 86_400_000).toISOString();
      await c.query(
        `CALL refresh_continuous_aggregate('energy_1d', '${from}'::timestamptz, '${to}'::timestamptz)`,
      );
      expectedKwh = k >= 2 ? k - 1 : null; // 1 kWh between consecutive readings
    } finally {
      await c.end();
    }
    // Freeze JS Date at the anchor (timers stay real) so the service's `new Date()` is the anchor too.
    jest.useFakeTimers({
      now: anchor,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'requestIdleCallback',
        'cancelIdleCallback',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    app = await createApp(
      {
        databaseUrl: fixture.dsn,
        host: '127.0.0.1',
        port: 0,
        allowRemote: false,
        auth: 'off',
        onlineThresholdS: 15,
        webDist: resolve(__dirname, 'web-fixture'),
      },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    jest.useRealTimers();
    await fixture?.drop();
  });

  const get = async (url: string, headers: Record<string, string> = {}) => {
    const res = await app.inject({ method: 'GET', url, headers });
    return res;
  };

  it('GET /devices/:id/latest returns the newest row per tag', async () => {
    const res = await get('/api/v1/devices/ov-1/latest');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.device_id).toBe('ov-1');
    expect(body.values.map((v: { key: string }) => v.key)).toEqual(['e_act_del', 'p_total']);
    const p = body.values.find((v: { key: string }) => v.key === 'p_total');
    expect(p).toMatchObject({ unit: 'W', value: 1500, quality: 0 });
    expect(Date.now() - Date.parse(p.time)).toBeLessThan(30_000);
    const e = body.values.find((v: { key: string }) => v.key === 'e_act_del');
    expect(e).toMatchObject({ unit: 'Wh', quality: 0 });
    expect(typeof e.value).toBe('number');
  });

  it('latest: empty values for a device without data, 404 unknown, 400 malformed', async () => {
    expect((await get('/api/v1/devices/empty-1/latest')).json()).toEqual({
      device_id: 'empty-1',
      values: [],
    });
    expect((await get('/api/v1/devices/nope/latest')).statusCode).toBe(404);
    expect((await get('/api/v1/devices/a%20b/latest')).statusCode).toBe(400);
  });

  it('GET /api/v1/overview reports online, values and today_kwh', async () => {
    const res = await get('/api/v1/overview');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Date.now() - Date.parse(body.generated_at)).toBeLessThan(30_000);
    const byId = Object.fromEntries(body.devices.map((d: { id: string }) => [d.id, d]));
    expect(byId['ov-1']).toMatchObject({ name: 'Overview 1', online: true });
    expect(byId['ov-1'].values.p_total).toMatchObject({ value: 1500, quality: 0, unit: 'W' });
    expect(byId['ov-1'].last_seen).toEqual(expect.any(String));
    expect(byId['ov-1'].today_kwh).toBe(expectedKwh);
    expect(typeof byId['ov-1'].today_complete).toBe('boolean');
    expect(byId['ov-2']).toMatchObject({
      online: false,
      last_seen: null,
      today_kwh: null,
      today_complete: false,
    });
    expect(byId['ov-2'].values.p_total).toMatchObject({ value: null, quality: 2 });
    // a device with no readings never reports energy (the web shows it as "not measured")
    expect(byId['empty-1']).toMatchObject({
      online: false,
      values: {},
      last_seen: null,
      today_kwh: null,
      today_complete: false,
    });
  });

  it('F-17b: a meter whose newest rows failed keeps its stored last-seen time', async () => {
    const at = new Date(anchor.getTime() - 10 * 86_400_000).toISOString();
    const db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    try {
      await db.query(`INSERT INTO device_last_good (device_id, last_good_at) VALUES ('ov-2', $1)`, [
        at,
      ]);
      const o = (await get('/api/v1/overview')).json();
      const d = o.devices.find((x: { id: string }) => x.id === 'ov-2');
      expect(d).toMatchObject({ online: false, last_seen: at, today_kwh: null });
      const t = (await get('/api/v1/topology?siteId=s1')).json();
      const td = t.connections
        .flatMap((c: { devices: { id: string }[] }) => c.devices)
        .find((x: { id: string }) => x.id === 'ov-2');
      expect(td).toMatchObject({ online: false, lastSeen: at });
    } finally {
      await db.query(`DELETE FROM device_last_good WHERE device_id = 'ov-2'`);
      await db.end();
    }
  });

  it('serves the web app at / with SPA fallback, never for /api', async () => {
    const root = await get('/');
    expect(root.statusCode).toBe(200);
    expect(root.body).toContain('spa-index');
    expect((await get('/app.js')).body).toContain('asset');
    const deep = await get('/devices/mtr-10/trends?x=1');
    expect(deep.statusCode).toBe(200);
    expect(deep.body).toContain('spa-index');
    const api = await get('/api/v1/nothing');
    expect(api.statusCode).toBe(404);
    expect(api.json()).toMatchObject({ statusCode: 404 });
    expect((await get('/api/nothing')).statusCode).toBe(404);
    expect((await get('/api/v1/health')).json()).toMatchObject({ db: 'up', live: 'down' });
  });

  it('allows CORS only for the Vite dev origins', async () => {
    for (const origin of ['http://localhost:5173', 'http://127.0.0.1:5173']) {
      const r = await get('/api/v1/health', { origin });
      expect(r.headers['access-control-allow-origin']).toBe(origin);
    }
    const bad = await get('/api/v1/health', { origin: 'http://evil.example' });
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });
});
