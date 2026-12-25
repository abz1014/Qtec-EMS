import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { SystemHealthChecks } from '../src/alarms/system-health.checks';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/** Window 2025-03-10T00:00Z .. 01:00Z = 60 minutes. */
const Q = 'from=2025-03-10T00:00:00Z&to=2025-03-10T01:00:00Z';

describe('data health e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(`INSERT INTO site (id, name) VALUES ('s2', 'Other site')`);
      await c.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ('dh-a', 's1', 'A', 'generic', 30, 'tcp1', true),
                ('dh-b', 's2', 'B', 'generic', 31, 'tcp1', true)`,
      );
      // devices set up before migration 0022: enabled_at not known
      await c.query(`UPDATE device SET enabled_at = NULL`);
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES
           ('dh-a', 'p', 'W', false), ('dh-a', 'q', 'VAR', false), ('dh-a', 'e', 'Wh', true),
           ('dh-b', 'p', 'W', false)`,
      );
      // dh-a/p: 60 minutes, minutes 10..19 have n_good = 0 (comm fail) -> 50 good.
      // dh-a/q: only the first 30 minutes exist (rest missing) -> 30 good.
      // dh-b/p: 45 good minutes (0..44), last good 00:44.
      // A row at exactly 01:00 (outside, exclusive) and before the window must not count.
      const ins = (dev: string, key: string, from: number, to: number, bad: [number, number]) =>
        c.query(
          `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
           SELECT TIMESTAMPTZ '2025-03-10T00:00:00Z' + i * INTERVAL '1 minute', t.id,
                  CASE WHEN i BETWEEN $4 AND $5 THEN NULL ELSE 1 END,
                  CASE WHEN i BETWEEN $4 AND $5 THEN NULL ELSE 1 END,
                  CASE WHEN i BETWEEN $4 AND $5 THEN NULL ELSE 1 END,
                  CASE WHEN i BETWEEN $4 AND $5 THEN 0 ELSE 6 END, 6,
                  CASE WHEN i BETWEEN $4 AND $5 THEN 2 ELSE 0 END
             FROM generate_series($2::int, $3::int) AS i
             CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = $1 AND key = $6) t`,
          [dev, from, to, bad[0], bad[1], key],
        );
      await ins('dh-a', 'p', -5, 60, [10, 19]);
      await ins('dh-a', 'q', 0, 29, [-1, -1]);
      await ins('dh-b', 'p', 0, 44, [-1, -1]);
      // counter-tag rows cannot exist in sample_1m by design; the is_counter filter is exercised
      // by the expected-slot count (tag 'e' is not counted).
      await c.query(`UPDATE device SET enabled = false WHERE id = 'mtr-10'`);
    } finally {
      await c.end();
    }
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

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const get = async (url: string): Promise<{ status: number; body: any }> => {
    const res = await app.inject({ method: 'GET', url: `/api/v1${url}` });
    return { status: res.statusCode, body: res.json() };
  };

  it('gives exact percentages for all enabled devices (disabled and no-tag devices excluded)', async () => {
    const r = await get(`/data-health?${Q}`);
    expect(r.status).toBe(200);
    // expected: dh-a 2 tags x 60 = 120, dh-b 1 x 60 = 60 -> 180; good 50+30+45 = 125
    expect(r.body).toEqual({
      pct: 69.44,
      goodSlots: 125,
      expectedSlots: 180,
      devices: [
        { id: 'dh-a', pct: 66.67, lastGood: '2025-03-10T00:59:00.000Z' },
        { id: 'dh-b', pct: 75, lastGood: '2025-03-10T00:44:00.000Z' },
      ],
    });
  });

  it('restricts to a site', async () => {
    const r = await get(`/data-health?siteId=s2&${Q}`);
    expect(r.body).toMatchObject({ pct: 75, goodSlots: 45, expectedSlots: 60 });
    expect(r.body.devices.map((d: { id: string }) => d.id)).toEqual(['dh-b']);
  });

  it('half-open range: from inclusive, to exclusive', async () => {
    const r = await get('/data-health?siteId=s2&from=2025-03-10T00:40:00Z&to=2025-03-10T00:45:00Z');
    expect(r.body).toMatchObject({ pct: 100, goodSlots: 5, expectedSlots: 5 });
  });

  it('unknown site and empty ranges report pct null / 0 good', async () => {
    expect((await get(`/data-health?siteId=nope&${Q}`)).body).toEqual({
      pct: null,
      goodSlots: 0,
      expectedSlots: 0,
      devices: [],
    });
    // a window that ends before any data was collected is "collecting", not 0 %
    const r = await get('/data-health?siteId=s2&from=2024-01-01T00:00:00Z&to=2024-01-01T01:00:00Z');
    expect(r.body).toMatchObject({ pct: null, collecting: true, goodSlots: 0, expectedSlots: 0 });
    expect(r.body.devices[0]).toMatchObject({ lastGood: null, pct: null, collecting: true });
  });

  it('nodeId: health over the node subtree, 404 unknown, null with reason when empty', async () => {
    const n = (id: string, parentId: string | null, kind: string, deviceId?: string) => ({
      id,
      parentId,
      kind,
      name: id,
      ...(deviceId ? { deviceId } : {}),
    });
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: { 'if-match': '0', 'content-type': 'application/json' },
      payload: JSON.stringify({
        siteId: 's1',
        nodes: [
          n('plant', null, 'site'),
          n('area-a', 'plant', 'area'),
          n('m-a', 'area-a', 'meter', 'dh-a'),
          n('area-none', 'plant', 'area'),
          n('area-notags', 'plant', 'area'),
          n('m-empty', 'area-notags', 'meter', 'empty-1'),
        ],
      }),
    });
    expect(put.statusCode).toBe(200);

    const area = await get(`/data-health?nodeId=area-a&${Q}`);
    expect(area.status).toBe(200);
    expect(area.body).toMatchObject({ pct: 66.67, goodSlots: 80, expectedSlots: 120 });
    expect(area.body.devices.map((d: { id: string }) => d.id)).toEqual(['dh-a']);
    // the whole site node sees the same single enabled-with-tags device
    expect((await get(`/data-health?nodeId=plant&siteId=s1&${Q}`)).body.devices).toHaveLength(1);
    // a meter node is its own subtree
    expect((await get(`/data-health?nodeId=m-a&${Q}`)).body.goodSlots).toBe(80);

    expect((await get(`/data-health?nodeId=nope&${Q}`)).status).toBe(404);

    const none = await get(`/data-health?nodeId=area-none&${Q}`);
    expect(none.status).toBe(200);
    expect(none.body).toMatchObject({ pct: null, devices: [] });
    expect(none.body.reason).toMatch(/no devices/);
    const notags = await get(`/data-health?nodeId=area-notags&${Q}`);
    expect(notags.body.pct).toBeNull();
    expect(notags.body.reason).toMatch(/analog tags/);
  });

  it('GET /sites lists sites', async () => {
    const r = await get('/sites');
    expect(r.status).toBe(200);
    expect(r.body.map((s: { id: string }) => s.id)).toEqual(['s1', 's2']);
    expect(r.body[1]).toEqual({ id: 's2', name: 'Other site', timezone: 'Asia/Karachi' });
  });

  it('validates the query', async () => {
    expect((await get('/data-health')).status).toBe(400);
    expect((await get(`/data-health?nodeId=a%20b&${Q}`)).status).toBe(400);
    expect(
      (await get('/data-health?from=2025-03-10T01:00:00Z&to=2025-03-10T00:00:00Z')).status,
    ).toBe(400);
    expect((await get(`/data-health?siteId=a%20b&${Q}`)).status).toBe(400);
  });

  // Kept last: it adds its own meter.
  it('a meter silent beyond the window takes its stored last good reading; over 30 days gets the flag (B1)', async () => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ('dh-old', 's1', 'Old', 'generic', 40, 'tcp1', true)`,
      );
      await c.query(`UPDATE device SET enabled_at = NULL WHERE id = 'dh-old'`);
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ('dh-old', 'p', 'W', false)`,
      );
      await c.query(
        `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
         SELECT date_trunc('minute', now()) - INTERVAL '40 days', id, 1, 1, 1, 6, 6, 0
           FROM tag WHERE device_id = 'dh-old'`,
      );
      const window = () => {
        const to = Date.now();
        return `from=${new Date(to - 3_600_000).toISOString()}&to=${new Date(to).toISOString()}`;
      };
      const meter = async (extra: string) => {
        const r = await get(`/data-health?siteId=s1&${window()}${extra}`);
        return r.body.devices.find((d: { id: string }) => d.id === 'dh-old');
      };
      // the service caches an answer per query, so each step asks with its own window
      const put = (age: string) =>
        c.query(
          `INSERT INTO device_last_good (device_id, last_good_at)
           VALUES ('dh-old', date_trunc('minute', now()) - $1::interval)
           ON CONFLICT (device_id) DO UPDATE SET last_good_at = EXCLUDED.last_good_at`,
          [age],
        );
      // a collector that started long ago, so the meter is past its first-start wait
      await c.query(
        `INSERT INTO collector_heartbeat (id, first_started_at, started_at, beat_at)
         VALUES (1, now() - INTERVAL '90 days', now(), now())
         ON CONFLICT (id) DO UPDATE SET first_started_at = EXCLUDED.first_started_at`,
      );
      // a value left in the future by a wrong clock is ignored, so the outage still shows
      await put('-1 year');
      expect((await meter('')).noData).toMatchObject({ overLookback: true });
      await new Promise((r) => setTimeout(r, 20));
      await put('40 days');
      expect((await meter('')).noData).toMatchObject({ overLookback: true });
      await put('2 days');
      await new Promise((r) => setTimeout(r, 20));
      const recent = (await meter('')).noData;
      expect(recent.overLookback).toBeUndefined();
      expect(Date.now() - Date.parse(recent.since)).toBeLessThan(2 * 86_400_000 + 120_000);
    } finally {
      await c.end();
    }
  });
});

describe('data health: window starts at the first reading (e2e)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      for (const id of ['f1', 'f2', 'f3', 'f4']) {
        await c.query(`INSERT INTO site (id, name) VALUES ($1, $1)`, [id]);
        await c.query(
          `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
           VALUES ($1, $2, $1, 'generic', 40, 'tcp1', true)`,
          [`dev-${id}`, id],
        );
        await c.query(
          `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ($1, 'p', 'W', false)`,
          [`dev-${id}`],
        );
        await c.query(`UPDATE device SET enabled_at = NULL WHERE id = $1`, [`dev-${id}`]);
      }
      // minutes [fromMin, toMin] after 2025-03-10T00:00Z; goodFrom..goodTo are good, others comm-fail rows.
      const rows = (id: string, fromMin: number, toMin: number, goodTo = toMin) =>
        c.query(
          `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
           SELECT TIMESTAMPTZ '2025-03-10T00:00:00Z' + i * INTERVAL '1 minute', t.id,
                  CASE WHEN i <= $4 THEN 1 END, CASE WHEN i <= $4 THEN 1 END, CASE WHEN i <= $4 THEN 1 END,
                  CASE WHEN i <= $4 THEN 6 ELSE 0 END, 6, CASE WHEN i <= $4 THEN 0 ELSE 2 END
             FROM generate_series($2::int, $3::int) AS i
             CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = $1) t`,
          [`dev-${id}`, fromMin, toMin, goodTo],
        );
      // f1 fresh install: 5 minutes of data, all in the last 5 minutes of the hour.
      await rows('f1', 55, 59);
      // f2 partial first hour: collecting for 30 minutes, all good.
      await rows('f2', 30, 59);
      // f3 real outage: collected for two days (and 20 min of the hour), then every reading failed.
      await rows('f3', -2880, 59, 19);
      // f4 collected for exactly 20 minutes, then stopped reporting good data (bad rows): an outage after start.
      await rows('f4', 20, 59, 24);
    } finally {
      await c.end();
    }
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

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const get = async (url: string): Promise<any> =>
    (await app.inject({ method: 'GET', url: `/api/v1${url}` })).json();

  it('fresh install (5 min of data): collecting, no percentage', async () => {
    const b = await get(`/data-health?siteId=f1&${Q}`);
    expect(b).toMatchObject({ pct: null, collecting: true, goodSlots: 0, expectedSlots: 0 });
    expect(b.devices).toEqual([expect.objectContaining({ id: 'dev-f1', collecting: true })]);
  });

  it('partial first hour: measured over the 30 minutes collected (100 %, not 50 %)', async () => {
    const b = await get(`/data-health?siteId=f2&${Q}`);
    expect(b).toMatchObject({ pct: 100, goodSlots: 30, expectedSlots: 30 });
    expect(b.collecting).toBeUndefined();
  });

  it('real outage after two days of collecting: low health, not collecting', async () => {
    const b = await get(`/data-health?siteId=f3&${Q}`);
    expect(b).toMatchObject({ pct: 33.33, goodSlots: 20, expectedSlots: 60 });
    expect(b.collecting).toBeUndefined();
  });

  it('outage after a short start (collected 40 min, 5 good): still low health', async () => {
    const b = await get(`/data-health?siteId=f4&${Q}`);
    expect(b).toMatchObject({ pct: 12.5, goodSlots: 5, expectedSlots: 40 });
  });

  it('the 5 minute alarm check follows the same rule', async () => {
    const checks = app.get(SystemHealthChecks, { strict: false });
    const now = Date.parse('2025-03-10T01:00:00Z');
    const run = (site: string) => checks.dataHealth(site, [`dev-${site}`], now);
    expect(await run('f1')).toEqual([{ deviceId: 'dev-f1', pct: null }]);
    expect(await run('f2')).toEqual([{ deviceId: 'dev-f2', pct: 100 }]);
    expect(await run('f3')).toEqual([{ deviceId: 'dev-f3', pct: 33.33 }]);
    expect(await run('f4')).toEqual([{ deviceId: 'dev-f4', pct: 12.5 }]);
  });
});

describe('data health: no data for 15 minutes, and the cause (F-17, owner answers 4 and 41) (e2e)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let c: Client;
  /** The minute after g3's newest stored reading: no row exists from here on. */
  let g3End: number;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    await c.query(`INSERT INTO site (id, name) VALUES ('g1', 'g1')`);
    // a meter on its own site, with an analog tag and not one reading ever
    await c.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ('dev-g1', 'g1', 'g1', 'generic', 50, 'tcp1', true)`,
    );
    await c.query(
      `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ('dev-g1', 'p', 'W', false)`,
    );
    // the trigger stamped enabled_at = now; this meter was set up long ago
    await c.query(`UPDATE device SET enabled_at = now() - interval '1 day' WHERE id = 'dev-g1'`);
    // g2: a working site (long history) whose only meter stopped 40 minutes ago
    await c.query(`INSERT INTO site (id, name) VALUES ('g2', 'g2')`);
    await c.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ('dev-g2', 'g2', 'g2', 'generic', 51, 'tcp1', true)`,
    );
    await c.query(
      `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ('dev-g2', 'p', 'W', false)`,
    );
    await c.query(`UPDATE device SET enabled_at = now() - interval '5 days' WHERE id = 'dev-g2'`);
    await c.query(
      `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
       SELECT date_trunc('minute', now()) - i * INTERVAL '1 minute', t.id, 1, 1, 1, 6, 6, 0
         FROM generate_series(40, 3000) AS i
         CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'dev-g2') t`,
    );
    // g3: a meter with a long history that was switched off and back on 30 minutes ago (enabled_at is newer than its data)
    await c.query(`INSERT INTO site (id, name) VALUES ('g3', 'g3')`);
    await c.query(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ('dev-g3', 'g3', 'g3', 'generic', 52, 'tcp1', true)`,
    );
    await c.query(
      `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ('dev-g3', 'p', 'W', false)`,
    );
    await c.query(
      `UPDATE device SET enabled_at = now() - interval '30 minutes' WHERE id = 'dev-g3'`,
    );
    await c.query(
      `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
       SELECT date_trunc('minute', now()) - i * INTERVAL '1 minute', t.id, 1, 1, 1, 6, 6, 0
         FROM generate_series(1, 3000) AS i
         CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'dev-g3') t`,
    );
    const newest = await c.query(
      `SELECT max(s.bucket) AS at FROM sample_1m s JOIN tag t ON t.id = s.tag_id WHERE t.device_id = 'dev-g3'`,
    );
    g3End = (newest.rows[0].at as Date).getTime() + 60_000;
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    await c?.end();
    await fixture?.drop();
  });

  const heartbeat = async (startedMinAgo: number, beatSecAgo: number) => {
    await c.query('DELETE FROM collector_heartbeat');
    await c.query(
      `INSERT INTO collector_heartbeat (first_started_at, started_at, beat_at, version)
       VALUES (now() - make_interval(mins => $1), now() - make_interval(mins => $1),
               now() - make_interval(secs => $2), 't')`,
      [startedMinAgo, beatSecAgo],
    );
  };
  // each call uses a new window end, so the 60 s cache never serves an old answer
  let n = 0;
  const live = async (site = 'g1', to = Date.now() - 61_000 - 1000 * ++n) => {
    const url = `/data-health?siteId=${site}&from=${new Date(to - 3_600_000).toISOString()}&to=${new Date(to).toISOString()}`;
    const res = await app.inject({ method: 'GET', url: `/api/v1${url}` });
    return res.json();
  };

  it('collector started 5 minutes ago, nothing read yet: collecting', async () => {
    await heartbeat(5, 3);
    const b = await live();
    expect(b).toMatchObject({ pct: null, collecting: true });
    expect(b.noData).toBeUndefined();
  });

  it('20 minutes, collector beating, no reading: no data, meters not replying', async () => {
    await heartbeat(20, 3);
    const b = await live();
    expect(b).toMatchObject({
      pct: null,
      noData: { cause: 'no_meter_replies', message: expect.stringContaining('no meter replies') },
    });
    expect(Date.parse(b.noData.since)).toBeLessThan(Date.now() - 19 * 60_000);
    expect(b.collecting).toBeUndefined();
    expect(b.devices[0]).toMatchObject({
      id: 'dev-g1',
      pct: null,
      noData: { cause: 'no_meter_replies' },
    });
  });

  it('20 minutes, last beat 10 minutes ago: collector not connected', async () => {
    await heartbeat(20, 600);
    const b = await live();
    expect(b.noData).toMatchObject({ cause: 'collector_not_connected' });
  });

  it('the alarm check: unknown inside 15 minutes, 0 % after (so the alarm fires)', async () => {
    const checks = app.get(SystemHealthChecks, { strict: false });
    await heartbeat(5, 3);
    expect(await checks.dataHealth('g1', ['dev-g1'], Date.now())).toEqual([
      { deviceId: 'dev-g1', pct: null },
    ]);
    await heartbeat(20, 3);
    expect(await checks.dataHealth('g1', ['dev-g1'], Date.now())).toEqual([
      { deviceId: 'dev-g1', pct: 0 },
    ]);
  });

  it('a working site that stopped 40 minutes ago: the lowered percentage, "no data since" its last reading, and the cause', async () => {
    await heartbeat(5000, 3);
    const b = await live('g2');
    expect(b.pct).toBeGreaterThan(0);
    expect(b.pct).toBeLessThan(60);
    expect(b.collecting).toBeUndefined();
    expect(b.noData).toMatchObject({ cause: 'no_meter_replies' });
    const ageMin = (Date.now() - Date.parse(b.noData.since)) / 60_000;
    expect(ageMin).toBeGreaterThan(38);
    expect(ageMin).toBeLessThan(42);
    expect(b.devices[0]).toMatchObject({ id: 'dev-g2', noData: { since: b.noData.since } });
    await heartbeat(5000, 600);
    expect((await live('g2')).noData).toMatchObject({ cause: 'collector_not_connected' });
  });

  it('a re-enabled meter with older history: good minutes are counted from the same start as expected ones, never over 100 %', async () => {
    await heartbeat(5000, 3);
    // the fixture stops writing rows at g3End, so the window must end there, not at the moving clock
    const b = await live('g3', g3End);
    expect(b.expectedSlots).toBeGreaterThanOrEqual(25);
    expect(b.expectedSlots).toBeLessThanOrEqual(30);
    // the data from before enabled_at is not counted: good equals expected exactly (not 60 of 30)
    expect(b.goodSlots).toBe(b.expectedSlots);
    expect(b.pct).toBe(100);
    expect(b.devices[0]).toMatchObject({ id: 'dev-g3', pct: 100 });
    const checks = app.get(SystemHealthChecks, { strict: false });
    expect(await checks.dataHealth('g3', ['dev-g3'], g3End + 30_000)).toEqual([
      { deviceId: 'dev-g3', pct: 100 },
    ]);
    // one minute missing since the re-enable must show: the older data must not fill the gap (the 100 % cap hides it)
    await c.query(
      `DELETE FROM sample_1m WHERE bucket = $1 AND tag_id IN (SELECT id FROM tag WHERE device_id = 'dev-g3')`,
      [new Date(g3End - 5 * 60_000)],
    );
    const [gap] = await checks.dataHealth('g3', ['dev-g3'], g3End + 30_000);
    expect(gap!.pct).toBeGreaterThan(95);
    expect(gap!.pct).toBeLessThan(100);
  });
});
