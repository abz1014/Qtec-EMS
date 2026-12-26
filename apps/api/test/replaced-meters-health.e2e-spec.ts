import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { DataHealthService } from '../src/history/data-health.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/**
 * Replaced meters in data health (F-11, R5-5). The links go straight into the database. Every meter has data all
 * through the hour, before and after its time at the place too, so a figure that takes a foreign minute or counts one
 * twice shows it. `a`, `b` and `d` have two analog tags, `c` has three.
 */
describe('replaced meters: data health', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let db: Client;

  /** `00:mm` of 10 March 2025, UTC (05:mm site time). */
  const t = (minute: number) =>
    `2025-03-10T${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}:00.000Z`;
  const TAGS: Record<string, string[]> = {
    a: ['p', 'q'],
    b: ['p', 'q'],
    c: ['p', 'q', 'r'],
    d: ['p', 'q'],
  };

  const fill = (device: string, from: number, to: number) =>
    db.query(
      `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
       SELECT TIMESTAMPTZ '2025-03-10T00:00:00Z' + i * INTERVAL '1 minute', t.id, 1, 1, 1, 6, 6, 0
         FROM generate_series($2::int, $3::int - 1) i CROSS JOIN tag t WHERE t.device_id = $1
       ON CONFLICT DO NOTHING`,
      [device, from, to],
    );

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    await db.query(`INSERT INTO site (id, name) VALUES ('s9', 'Swap site')`);
    for (const [i, id] of Object.keys(TAGS).entries()) {
      await db.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ($1, 's9', upper($1), 'generic', $2, 'tcp1', true)`,
        [id, 40 + i],
      );
      for (const key of TAGS[id]!)
        await db.query(
          `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ($1, $2, 'W', false)`,
          [id, key],
        );
    }
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const node = (id: string, parentId: string | null, kind: string, deviceId?: string) => ({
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
        siteId: 's9',
        nodes: [
          node('plant9', null, 'site'),
          node('area9', 'plant9', 'area'),
          node('place', 'area9', 'meter', 'b'),
        ],
      }),
    });
    expect(put.statusCode).toBe(200);
  });

  afterAll(async () => {
    await app?.close();
    await db?.end();
    await fixture?.drop();
  });

  beforeEach(async () => {
    await db.query('DELETE FROM app.meter_replacement');
    await db.query('DELETE FROM app.device_retirement');
    await db.query(`UPDATE device SET enabled = true WHERE site_id = 's9'`);
    await db.query(`UPDATE device SET enabled_at = NULL WHERE site_id = 's9'`);
    await db.query(
      `DELETE FROM sample_1m WHERE tag_id IN (SELECT id FROM tag WHERE device_id = ANY($1))`,
      [Object.keys(TAGS)],
    );
    await db.query(`DELETE FROM device_last_good WHERE device_id = ANY($1)`, [Object.keys(TAGS)]);
    for (const id of Object.keys(TAGS)) await fill(id, 0, 60);
    app.get(DataHealthService).clearCache();
  });

  const retire = async (id: string, at: string) => {
    await db.query(`UPDATE device SET enabled = false WHERE id = $1`, [id]);
    await db.query(`INSERT INTO app.device_retirement (device_id, retired_at) VALUES ($1, $2)`, [
      id,
      at,
    ]);
  };
  /** old, new, end of the old, start of the new; the old meter is retired at its end, as the API will do. */
  const links = async (rows: [string, string, number, number][], retired = true) => {
    for (const [oldId, newId, end, start] of rows) {
      await db.query(
        `INSERT INTO app.meter_replacement (id, site_id, node_id, old_device_id, new_device_id, old_end_at, new_start_at)
         VALUES (gen_random_uuid(), 's9', 'place', $1, $2, $3, $4)`,
        [oldId, newId, t(end), t(start)],
      );
      if (retired) await retire(oldId, t(end));
    }
  };
  /** Meters that are no part of a case are switched off, so that the site holds the case's meters only. */
  const only = async (...ids: string[]) =>
    db.query(`UPDATE device SET enabled = false WHERE site_id = 's9' AND id <> ALL($1)`, [ids]);

  const health = async (from = 0, to = 60, extra = 'siteId=s9') => {
    app.get(DataHealthService).clearCache();
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/data-health?${extra}&from=${t(from)}&to=${t(to)}`,
    });
    expect(res.statusCode).toBe(200);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return res.json() as any;
  };
  const figures = (r: { pct: number; goodSlots: number; expectedSlots: number }) => [
    r.goodSlots,
    r.expectedSlots,
  ];
  const ids = (r: { devices: { id: string }[] }) => r.devices.map((d) => d.id);

  it('shows one line for a place, the gap counted as missing, and names both meters', async () => {
    await links([['a', 'b', 30, 40]]);
    await only('b');
    const r = await health();
    expect(ids(r)).toEqual(['b']);
    // a 30 minutes, 10 missing, b 20 minutes, two tags
    expect(figures(r)).toEqual([100, 120]);
    expect(r.devices[0].pct).toBe(83.33);
    expect(r.devices[0].lastGood).toBe(t(59));
    expect(r.devices[0].note).toBe(
      'Meter replaced on 10 Mar 05:30: A by B; no data for 10 minutes.',
    );
    for (const extra of ['nodeId=area9', 'nodeId=place'])
      expect(await health(0, 60, extra)).toEqual(r);
  });

  it('takes each meter for its own time only: a range before, across and after the change', async () => {
    await links([['a', 'b', 30, 40]]);
    await only('b');
    // b read on the bench before it took over, a read on after it gave way: neither counts
    await db.query(`DELETE FROM sample_1m WHERE tag_id IN (SELECT id FROM tag WHERE device_id = 'a')
      AND bucket >= '2025-03-10T00:10:00Z' AND bucket < '2025-03-10T00:30:00Z'`);
    expect(figures(await health(0, 30))).toEqual([20, 60]);
    expect(figures(await health(30, 40))).toEqual([0, 20]);
    const after = await health(40, 60);
    expect(figures(after)).toEqual([40, 40]);
    expect(after.devices[0].note).toBeUndefined();
  });

  it('runs over a chain of three and ends at the retirement of the newest', async () => {
    await links([
      ['a', 'b', 20, 20],
      ['b', 'c', 30, 35],
    ]);
    await retire('c', t(50));
    await only();
    await db.query(
      `UPDATE app.hierarchy_node SET device_id = 'c' WHERE site_id = 's9' AND id = 'place'`,
    );
    try {
      const r = await health();
      expect(ids(r)).toEqual(['c']);
      // a 20 x 2, b 10 x 2, gap 5 x 3 (the meter that comes next), c 15 x 3
      expect(figures(r)).toEqual([105, 120]);
      expect(r.devices[0].note).toBe(
        'Meter replaced on 10 Mar 05:20: A by B; on 10 Mar 05:30: B by C; no data for 5 minutes.',
      );
    } finally {
      await db.query(
        `UPDATE app.hierarchy_node SET device_id = 'b' WHERE site_id = 's9' AND id = 'place'`,
      );
    }
  });

  it('does not count a minute twice when the old meter is switched on again elsewhere', async () => {
    await links([['a', 'b', 30, 30]], false);
    await only('a', 'b');
    const r = await health();
    expect(ids(r)).toEqual(['a', 'b']);
    expect(r.devices.map((d: { pct: number }) => d.pct)).toEqual([100, 100]);
    // the place 60 minutes, the spare the 30 after it gave way
    expect(figures(r)).toEqual([180, 180]);
  });

  it('starts the place with the first reading of the oldest meter, not before', async () => {
    await links([['a', 'b', 30, 30]]);
    await only('b');
    await db.query(`DELETE FROM sample_1m WHERE tag_id IN (SELECT id FROM tag WHERE device_id = 'a')
      AND bucket < '2025-03-10T00:10:00Z'`);
    expect(figures(await health())).toEqual([100, 100]);
    // an oldest meter with no reading at all: the place starts where the next one starts to count
    await db.query(
      `DELETE FROM sample_1m WHERE tag_id IN (SELECT id FROM tag WHERE device_id = 'a')`,
    );
    expect(figures(await health())).toEqual([60, 60]);
  });

  it('says since when a place has had no data: the last reading of the old meter', async () => {
    await only('b');
    const at = (minutesAgo: number) =>
      new Date(Math.floor(Date.now() / 60_000) * 60_000 - minutesAgo * 60_000);
    await db.query(
      `DELETE FROM sample_1m WHERE tag_id IN (SELECT id FROM tag WHERE device_id IN ('a', 'b'))`,
    );
    await db.query(
      `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
       SELECT $1::timestamptz + i * INTERVAL '1 minute', t.id, 1, 1, 1, 6, 6, 0
         FROM generate_series(0, 59) i CROSS JOIN tag t WHERE t.device_id = 'a'`,
      [at(120)],
    );
    await db.query(
      `INSERT INTO app.meter_replacement (id, site_id, node_id, old_device_id, new_device_id, old_end_at, new_start_at)
       VALUES (gen_random_uuid(), 's9', 'place', 'a', 'b', $1, $1)`,
      [at(60)],
    );
    await retire('a', at(60).toISOString());
    app.get(DataHealthService).clearCache();
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/data-health?siteId=s9&from=${at(120).toISOString()}&to=${at(0).toISOString()}`,
    });
    const r = res.json();
    expect(r.devices).toHaveLength(1);
    expect(r.devices[0]).toMatchObject({ id: 'b', pct: 50, lastGood: at(61).toISOString() });
    expect(r.devices[0].noData.since).toBe(at(61).toISOString());
    expect(r.noData.since).toBe(at(61).toISOString());
  });
});
