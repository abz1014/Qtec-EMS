import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { ScopeResolver } from '../src/alarms/scope-resolver';
import { createApp } from '../src/app.factory';
import { BillingService } from '../src/billing/billing.service';
import { DemandService } from '../src/demand/demand.service';
import { HistoryRepository } from '../src/history/history.repository';
import { StatsService } from '../src/history/stats.service';
import { Fixture, createFixture } from './db-fixture';
import { saveVersion, type Send } from './tariff-save';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/**
 * Replaced meters in demand (new and old) and in the incomers of a bill (F-11, R5-3). The links go straight into the
 * database. Meter `a` draws 60 kW, `b` 120 kW, `c` 180 kW, each sending all day (before and after its time at the
 * place too), so a figure that takes a foreign minute or adds two of them shows it.
 */
describe('replaced meters: demand and bill incomers', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let db: Client;

  /** `h:mm` of 10 November 2026, UTC. */
  const t = (time: string) => `2026-11-10T${time.padStart(5, '0')}:00.000Z`;
  const DAY_END = '2026-11-11T00:00:00.000Z';

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    await db.query(
      `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    await db.query(`INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled) VALUES
      ('a', 's1', 'A', 'generic', 1, 'tcp1', true), ('b', 's1', 'B', 'generic', 2, 'tcp1', true),
      ('c', 's1', 'C', 'generic', 3, 'tcp1', true), ('x', 's1', 'X', 'generic', 4, 'tcp1', true),
      ('d', 's1', 'D', 'generic', 5, 'tcp1', true)`);
    await db.query(`INSERT INTO tag (device_id, key, unit, is_counter) VALUES
      ('a', 'e_act_del', 'Wh', true), ('b', 'e_act_del', 'Wh', true), ('c', 'e_act_del', 'Wh', true),
      ('d', 'e_act_del', 'Wh', true), ('a', 'p_total', 'W', false), ('b', 'p_total', 'kW', false), ('c', 'p_total', 'W', false)`);
    await db.query(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT $1::timestamptz + i * INTERVAL '1 minute', t.id,
              i * CASE t.device_id WHEN 'a' THEN 1000 WHEN 'b' THEN 2000 WHEN 'd' THEN 500 ELSE 3000 END, 0
         FROM generate_series(0, 360) i CROSS JOIN tag t WHERE t.is_counter`,
      [t('0:00')],
    );
    // the meter's own readings: a flat load, one peak inside its time and one outside it
    const sample = (device: string, at: string, value: number) =>
      db.query(
        `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
         SELECT $2::timestamptz, id, $3, $3, $3, 1, 1, 0 FROM tag WHERE device_id = $1 AND key = 'p_total'`,
        [device, at, value],
      );
    await sample('a', t('0:15'), 60_000);
    await sample('a', t('1:05'), 70_000); // a's own peak, before 01:10
    await sample('a', t('1:40'), 900_000); // after a gave way (switched on again as a spare)
    await sample('b', t('0:20'), 800); // on the bench, before it took over (kW)
    await sample('b', t('1:45'), 130); // b at the place
    await sample('c', t('0:30'), 700_000);
    await sample('c', t('2:30'), 180_000);
    await db.query(
      `SELECT ems_compute_energy('2026-11-09T00:00:00Z'::timestamptz, '2026-11-12T00:00:00Z'::timestamptz)`,
    );
    await db.query(`CALL refresh_continuous_aggregate('sample_1h', NULL, NULL)`);

    await start();
  });

  const start = async () => {
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  };

  afterAll(async () => {
    await app?.close();
    await db?.end();
    await fixture?.drop();
  });

  /** The tree with `device` as the site's only incomer. */
  const tree = async (device: string) => {
    await db.query(`DELETE FROM app.hierarchy_node WHERE site_id = 's1'`);
    const node = (id: string, parent: string | null, kind: string, meter: string | null = null) =>
      db.query(
        `INSERT INTO app.hierarchy_node (site_id, id, parent_id, kind, name, device_id, is_total, path, depth)
         VALUES ('s1', $1, $2, $3, $1, $4, $5, $6, $7)`,
        [id, parent, kind, meter, meter !== null, `/s1/${parent ?? ''}/${id}/`, parent ? 1 : 0],
      );
    await node('root', null, 'site');
    await node('grid', 'root', 'supply');
    await node('incomer', 'grid', 'meter', device);
  };
  /** old, new, end of the old, start of the new; an old meter is also retired at its end, as the API will do. */
  const links = async (rows: [string, string, string, string][], retire = true) => {
    await db.query('DELETE FROM app.meter_replacement');
    await db.query(`UPDATE device SET enabled = true WHERE site_id = 's1'`);
    for (const [oldId, newId, end, start] of rows) {
      await db.query(
        `INSERT INTO app.meter_replacement (id, site_id, node_id, old_device_id, new_device_id, old_end_at, new_start_at)
         VALUES (gen_random_uuid(), 's1', 'incomer', $1, $2, $3, $4)`,
        [oldId, newId, end, start],
      );
      if (!retire) continue;
      await db.query(`UPDATE device SET enabled = false WHERE id = $1`, [oldId]);
      await db.query(`INSERT INTO app.device_retirement (device_id, retired_at) VALUES ($1, $2)`, [
        oldId,
        end,
      ]);
    }
    // the stats service keeps the links for a moment
    (app.get(StatsService) as unknown as { kept?: unknown }).kept = undefined;
  };

  const demand = async (query: string) => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/demand?${query}&series=true` });
    expect(res.statusCode).toBe(200);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return res.json() as any;
  };
  /** `HH:mm` -> kW of each half hour. */
  const series = async (from: string, to: string, extra = '') => {
    const r = await demand(`from=${t(from)}&to=${t(to)}${extra}`);
    return Object.fromEntries(
      r.series.map((p: { start: string; kw: number | null }) => [p.start.slice(11, 16), p.kw]),
    );
  };
  const maxOf = async (device: string, from: string, to: string) => {
    const r = await app.get(StatsService).stats(device, ['p_total'], new Date(from), new Date(to));
    const s = r.stats[0]!;
    return { max: s.max, maxAt: s.maxAt?.slice(11, 16), unit: s.unit };
  };

  it('works as before on a database without the table', async () => {
    await tree('b');
    // an EMS that starts on such a database: the table goes before the app is up
    await app.close();
    await db.query('ALTER TABLE app.meter_replacement RENAME TO meter_replacement_gone');
    try {
      await start();
      expect((await app.get(ScopeResolver).directory('s1')).replacedIds).toEqual([]);
      expect(await series('0:00', '2:00')).toEqual({
        '00:00': 120,
        '00:30': 120,
        '01:00': 120,
        '01:30': 120,
      });
      expect(await maxOf('b', t('0:00'), t('3:00'))).toMatchObject({ max: 800, maxAt: '00:20' });
      const bill = await app.get(BillingService).get('s1', Date.parse(t('1:00')));
      expect(bill.connections[0]!.incomerDeviceIds).toEqual(['b']);
    } finally {
      await app.close();
      await db.query('ALTER TABLE app.meter_replacement_gone RENAME TO meter_replacement');
      await start();
    }
  });

  it('a change without a gap gives full half hours, never old and new added', async () => {
    await tree('b');
    await links([['a', 'b', t('1:00'), t('1:00')]]);
    expect(await series('0:00', '2:00')).toEqual({
      '00:00': 60,
      '00:30': 60,
      '01:00': 120,
      '01:30': 120,
    });
    // a change inside a half hour: half from each
    await links([['a', 'b', t('1:10'), t('1:10')]]);
    expect((await series('0:00', '2:00'))['01:00']).toBe(100);
    const r = await demand(`from=${t('0:00')}&to=${t('2:00')}`);
    expect(r.sources.deviceIds).toEqual(['a', 'b']);
    expect(r.countsFrom).toBe(t('0:00'));
  });

  it('a gap makes its half hour "not measured" and no other, also with an old meter still enabled', async () => {
    await tree('b');
    for (const retire of [true, false]) {
      await links([['a', 'b', t('1:10'), t('1:20')]], retire);
      expect(await series('0:00', '2:00')).toEqual({
        '00:00': 60,
        '00:30': 60,
        '01:00': null,
        '01:30': 120,
      });
    }
  });

  it('a chain of three reads each meter for its own part, by site, node or newest meter', async () => {
    await tree('c');
    await links([
      ['a', 'b', t('1:00'), t('1:00')],
      ['b', 'c', t('2:00'), t('2:00')],
    ]);
    const want = { '00:30': 60, '01:00': 120, '01:30': 120, '02:00': 180 };
    for (const scope of ['', '&nodeId=grid', '&nodeId=incomer', '&deviceId=c'])
      expect(await series('0:30', '2:30', scope)).toEqual(want);
    // an old meter asked for is only that meter, for its own time: nothing before or after
    expect(await series('0:00', '3:00', '&deviceId=a')).toEqual({ '00:00': 60, '00:30': 60 });
    expect(await series('0:00', '3:00', '&deviceId=b')).toEqual({ '01:00': 120, '01:30': 120 });
  });

  it('counts from the oldest meter, not from what the new one read on the bench', async () => {
    await tree('b');
    await links([['a', 'b', t('2:00'), t('2:00')]]);
    await db.query(
      `DELETE FROM counter_reading WHERE time < $1 AND tag_id = (SELECT id FROM tag WHERE device_id = 'a' AND is_counter)`,
      [t('0:30')],
    );
    try {
      const r = await demand(`from=${t('0:00')}&to=${t('2:00')}`);
      expect(r.countsFrom).toBe(t('0:30'));
      expect(r.intervals.skipped).toBe(0);
    } finally {
      await db.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT $1::timestamptz + i * INTERVAL '1 minute', id, i * 1000, 0
           FROM generate_series(0, 29) i, tag WHERE device_id = 'a' AND is_counter`,
        [t('0:00')],
      );
    }
  });

  it('cuts at a month edge of the site clock', async () => {
    await tree('b');
    const edge = '2026-11-10T19:00:00.000Z'; // 00:00 on 11 November in Karachi
    await links([['a', 'b', edge, edge]]);
    const r = await demand(`from=${t('0:00')}&to=${DAY_END}&cuts=${t('0:00')},${edge},${DAY_END}`);
    expect(r.buckets[0].peak.kw).toBe(60);
  });

  it('a retired newest meter ends the place, the old part stays', async () => {
    await tree('b');
    await links([['a', 'b', t('1:00'), t('1:00')]]);
    await db.query(`UPDATE device SET enabled = false WHERE id = 'b'`);
    await db.query(`INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('b', $1)`, [
      t('2:00'),
    ]);
    const s = await series('0:00', '3:00', '&deviceId=b');
    expect(s).toEqual({ '00:00': 60, '00:30': 60, '01:00': 120, '01:30': 120 });
    // retired with no date: the newest meter is never counted, the old one still is up to the change
    await db.query(`DELETE FROM app.device_retirement WHERE device_id = 'b'`);
    expect(await series('0:00', '1:00')).toEqual({ '00:00': 60, '00:30': 60 });
  });

  it('an undone link changes nothing', async () => {
    await tree('b');
    await links([['a', 'b', t('1:00'), t('1:00')]], false);
    await db.query('UPDATE app.meter_replacement SET undone_at = now()');
    expect(await series('0:00', '2:00')).toEqual({
      '00:00': 120,
      '00:30': 120,
      '01:00': 120,
      '01:30': 120,
    });
    expect(await maxOf('b', t('0:00'), t('3:00'))).toMatchObject({ max: 800 });
  });

  it('old demand: the highest value over the parts, in the newest meter unit, no foreign reading', async () => {
    await tree('b');
    await links([['a', 'b', t('1:10'), t('1:20')]]);
    // minute rows: a's 70 kW at 01:05 is below b's 130 kW; neither the bench 800 kW nor the spare's 900 kW
    expect(await maxOf('b', t('0:00'), t('3:00'))).toEqual({
      max: 130,
      maxAt: '01:45',
      unit: 'kW',
    });
    expect(await maxOf('a', t('0:00'), t('3:00'))).toEqual({
      max: 70_000,
      maxAt: '01:05',
      unit: 'W',
    });
    const avg = await app
      .get(StatsService)
      .stats('b', ['p_total'], new Date(t('0:00')), new Date(t('3:00')));
    expect(avg.stats[0]!.avg).toBeCloseTo((60 + 70 + 130) / 3, 9);
    expect(avg.stats[0]!.min).toBe(60);
  });

  it('old demand over hour rows keeps the hour of the change clean', async () => {
    await tree('b');
    await links([['a', 'b', t('1:30'), t('1:30')]]);
    const [from, to] = ['2026-11-09T00:00:00Z', '2026-11-13T00:00:00Z'];
    // the hour 01:00 holds a's 900 kW at 01:40 and nothing of b before 01:30
    expect(await maxOf('b', from, to)).toEqual({ max: 130, maxAt: '01:45', unit: 'kW' });
    expect(await maxOf('a', from, to)).toEqual({ max: 70_000, maxAt: '01:05', unit: 'W' });
    const windows = [{ from: new Date(from), to: new Date(to) }];
    const [b, a, x] = await app.get(StatsService).bucketMax(['b', 'a', 'x'], ['p_total'], windows);
    expect(b![0]).toEqual([{ key: 'p_total', unit: 'kW', max: 130, maxAt: t('1:45') }]);
    expect(a![0]).toEqual([{ key: 'p_total', unit: 'W', max: 70_000, maxAt: t('1:05') }]);
    expect(x![0]).toEqual([]);
  });

  it('a bill lists the meters of the place, cut at site midnight', async () => {
    await tree('b');
    const midnight = '2026-11-30T19:00:00.000Z'; // 1 December 00:00 in Karachi
    await links([['a', 'b', midnight, midnight]]);
    const billing = app.get(BillingService);
    const ids = async (at: string) =>
      (await billing.get('s1', Date.parse(at))).connections.map((c) => c.incomerDeviceIds);
    expect(await ids('2026-11-15T00:00:00Z')).toEqual([['a']]);
    expect(await ids('2026-12-15T00:00:00Z')).toEqual([['b']]);
    const change = '2026-11-15T06:00:00.000Z';
    await links([['a', 'b', change, change]]);
    expect(await ids('2026-11-15T00:00:00Z')).toEqual([['a', 'b']]);

    // with two connections the assignment of either meter means the place
    await db.query(`INSERT INTO app.utility_connection (id, site_id, name)
      VALUES ('00000000-0000-4000-8000-000000000002', 's1', 'Second')`);
    try {
      for (const stored of ['a', 'b']) {
        await db.query('DELETE FROM app.utility_incomer');
        await db.query(
          `INSERT INTO app.utility_incomer (device_id, connection_id)
           VALUES ($1, '00000000-0000-4000-8000-000000000002')`,
          [stored],
        );
        const r = await billing.get('s1', Date.parse(t('12:00')));
        const second = r.connections.find((c) => c.name === 'Second')!;
        expect(second.incomerDeviceIds).toEqual(['a', 'b']);
        expect(second.assignedDeviceIds).toEqual([stored]);
        expect(r.unassignedDeviceIds).toEqual([]);
        expect(r.warnings).toEqual([]);
      }
    } finally {
      await db.query('DELETE FROM app.utility_incomer');
      await db.query(`DELETE FROM app.utility_connection WHERE name = 'Second'`);
    }
  });

  const bill = async (at: string) =>
    (await app.get(BillingService).get('s1', Date.parse(at))).connections[0]!.incomerDeviceIds;
  const noFalseWarning = (warnings: string[]) =>
    expect(warnings.filter((w) => /counter|No utility incomer|No meter found/.test(w))).toEqual([]);

  it('does not list the newest meter for a gap before it was at the place', async () => {
    await tree('b');
    // a ends before the November bill does, b starts in December
    await links([['a', 'b', '2026-11-30T05:00:00.000Z', '2026-11-30T19:10:00.000Z']]);
    expect(await bill('2026-11-15T00:00:00Z')).toEqual(['a']);
    await tree('c');
    await links([
      ['a', 'b', '2026-11-30T05:00:00.000Z', '2026-11-30T19:10:00.000Z'],
      ['b', 'c', '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z'],
    ]);
    expect(await bill('2026-11-15T00:00:00Z')).toEqual(['a']);

    await tree('b');
    await links([['a', 'b', t('1:00'), t('2:00')]]);
    for (const scope of ['', '&deviceId=b']) {
      const r = await demand(`from=${t('0:00')}&to=${t('1:30')}${scope}`);
      expect(r.sources.deviceIds).toEqual(['a']);
      noFalseWarning(r.warnings);
      // a range wholly inside the gap has no meter at all, and says nothing wrong about it
      const inside = await demand(`from=${t('1:00')}&to=${t('2:00')}${scope}`);
      expect(inside.sources.deviceIds).toEqual([]);
      expect(inside.intervals.skipped).toBe(2);
      noFalseWarning(inside.warnings);
    }
  });

  it('keeps the demand of the place when an old meter has no reading at all', async () => {
    await tree('c');
    await links([
      ['a', 'b', t('1:00'), t('1:00')],
      ['b', 'c', t('2:00'), t('2:00')],
    ]);
    const counter = `(SELECT id FROM tag WHERE device_id = 'a' AND is_counter)`;
    const restore = () =>
      db.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT $1::timestamptz + i * INTERVAL '1 minute', id, i * 1000, 0
           FROM generate_series(0, 360) i, tag WHERE device_id = 'a' AND is_counter
         ON CONFLICT DO NOTHING`,
        [t('0:00')],
      );
    await db.query(`DELETE FROM counter_reading WHERE tag_id = ${counter}`);
    try {
      // b read on the bench from 00:00: it counts from its start at the place
      const r = await demand(`from=${t('0:00')}&to=${t('3:00')}`);
      expect(r.countsFrom).toBe(t('1:00'));
      expect(await series('0:00', '3:00')).toEqual({
        '01:00': 120,
        '01:30': 120,
        '02:00': 180,
        '02:30': 180,
      });
      // the same when the old meter has no kWh counter at all
      await db.query(`UPDATE tag SET key = 'gone' WHERE device_id = 'a' AND is_counter`);
      expect((await demand(`from=${t('0:00')}&to=${t('3:00')}`)).countsFrom).toBe(t('1:00'));
    } finally {
      await db.query(`UPDATE tag SET key = 'e_act_del' WHERE device_id = 'a' AND is_counter`);
      await restore();
    }
  });

  it('does not start the place at a reading a meter made after it left', async () => {
    await tree('c');
    await links([
      ['a', 'b', t('1:00'), t('1:00')],
      ['b', 'c', t('2:00'), t('2:00')],
    ]);
    const readings = (device: string, step: number) =>
      db.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT $2::timestamptz + i * INTERVAL '1 minute', id, i * ${step}, 0
           FROM generate_series(0, 360) i, tag
          WHERE device_id = $1 AND is_counter
         ON CONFLICT DO NOTHING`,
        [device, t('0:00')],
      );
    const drop = (device: string, before: string) =>
      db.query(
        `DELETE FROM counter_reading WHERE time < $2
            AND tag_id = (SELECT id FROM tag WHERE device_id = $1 AND is_counter)`,
        [device, before],
      );
    const countsFrom = async (extra = '') =>
      (await demand(`from=${t('0:00')}&to=${t('4:00')}${extra}`)).countsFrom;
    try {
      // a never read at the place; its first reading is from after it left
      await drop('a', t('1:30'));
      expect(await countsFrom()).toBe(t('1:00'));
      expect((await series('0:00', '2:00'))['01:00']).toBe(120);
      expect(await countsFrom('&deviceId=a')).toBeNull();
      // the same for a later meter: c starts late, b's reading from after it left does not count
      await drop('a', t('7:00'));
      await drop('b', t('2:30'));
      await drop('c', t('3:00'));
      expect(await countsFrom()).toBe(t('3:00'));
    } finally {
      await readings('a', 1000);
      await readings('b', 2000);
      await readings('c', 3000);
    }
  });

  it('leaves a swap done the old way beside the place as it was', async () => {
    await tree('b');
    await db.query(
      `INSERT INTO app.hierarchy_node (site_id, id, parent_id, kind, name, device_id, is_total, path, depth)
       VALUES ('s1', 'older', 'grid', 'meter', 'older', 'd', true, '/s1/grid/older/', 1)`,
    );
    await links([['a', 'b', t('1:00'), t('1:00')]]);
    await db.query(`UPDATE device SET enabled = false WHERE id = 'd'`);
    await db.query(`INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('d', $1)`, [
      t('0:30'),
    ]);
    expect(await series('0:00', '1:30')).toEqual({ '00:00': 30, '00:30': 60, '01:00': 120 });
    expect(await bill(t('12:00'))).toEqual(['a', 'b', 'd']);
    // a bill wholly before the change still lists d
    await links([['a', 'b', '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z']]);
    await db.query(`UPDATE device SET enabled = false WHERE id = 'd'`);
    await db.query(
      `INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('d', $1)
       ON CONFLICT (device_id) DO UPDATE SET retired_at = EXCLUDED.retired_at`,
      [t('0:30')],
    );
    expect(await bill(t('12:00'))).toEqual(['a', 'd']);
    await db.query(`UPDATE device SET enabled = true WHERE id = 'd'`);
  });

  it('gives no warning for a linked old meter that has no retirement date', async () => {
    await tree('b');
    await links([['a', 'b', t('1:00'), t('1:00')]], false);
    await db.query(`UPDATE device SET enabled = false WHERE id = 'a'`);
    const r = await app.get(BillingService).get('s1', Date.parse(t('12:00')));
    expect(r.warnings).toEqual([]);
    expect(r.connections[0]!.incomerDeviceIds).toEqual(['a', 'b']);
  });

  it('ends an old meter asked by its own id at the link, also while it is still enabled', async () => {
    await tree('b');
    await links([['a', 'b', t('1:00'), t('1:00')]], false);
    expect(await series('0:00', '3:00', '&deviceId=a')).toEqual({ '00:00': 60, '00:30': 60 });
  });

  const send: Send = async (method, url, body) => {
    const res = await app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      headers: {
        [CSRF_HEADER]: CSRF_VALUE,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
  };
  const RATES = {
    schemaVersion: 1,
    currency: 'PKR',
    peakWindows: [{ startHour: 18, endHour: 22 }],
    peakRatePerKwh: 20,
    offPeakRatePerKwh: 10,
    mdiRatePerKw: 1000,
    fixedChargePerMonth: 30000,
  };

  // the demand register of one meter is not comparable with the plain power of the other: meter first, then highest
  // `unreadable`: the newest meter's tags cannot be read as power, so no entry of the answer is usable as it stands
  it.each([
    ['only the old meter', { a: 66 }, {}, 130, '1:45', undefined],
    ['only the new meter', { b: 90 }, { '0:45': 150 }, 150, '0:45', undefined],
    ['both, the new one higher', { a: 66, b: 90 }, { '0:45': 150 }, 90, '1:30', undefined],
    ['both, the old one higher', { a: 66, b: 40 }, {}, 66, '0:30', undefined],
    ['neither', {}, {}, 130, '1:45', undefined],
    ['the old meter, the new one in A', { a: 66 }, {}, 66, '0:30', { unit: 'A', value: 5 }],
    ['the old meter, the new one empty', { a: 66 }, {}, 66, '0:30', { unit: null, value: null }],
  ])(
    'takes the highest of each meter own best demand value: register on %s',
    async (
      _name,
      registers: { a?: number; b?: number },
      spikes: Record<string, number>,
      kw,
      at,
      unreadable: { unit: string | null; value: number | null } | undefined,
    ) => {
      await tree('b');
      await links([['a', 'b', t('1:00'), t('1:00')]]);
      if (!(await send('GET', '/cost/tariff/versions')).body.versions.length)
        expect((await saveVersion(send, { tariff: RATES })).status).toBe(201);
      const refresh = () => db.query(`CALL refresh_continuous_aggregate('sample_1h', NULL, NULL)`);
      const put = (device: string, key: string, at: string, value: number) =>
        db.query(
          `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
           SELECT $3::timestamptz, id, $4, $4, $4, 1, 1, 0 FROM tag WHERE device_id = $1 AND key = $2`,
          [device, key, at, value],
        );
      try {
        for (const [device, value] of Object.entries(registers)) {
          // a in W, b in kW
          await db.query(
            `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ($1, 'p_dmd_present', $2, false)`,
            [device, device === 'a' ? 'W' : 'kW'],
          );
          await put(
            device,
            'p_dmd_present',
            t(device === 'a' ? '0:30' : '1:30'),
            device === 'a' ? value! * 1000 : value!,
          );
        }
        for (const [time, value] of Object.entries(spikes))
          await put('a', 'p_total', t(time), value * 1000);
        if (unreadable) {
          await db.query(`UPDATE tag SET unit = 'A' WHERE device_id = 'b' AND key = 'p_total'`);
          await db.query(
            `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ('b', 'p_dmd_present', $1, false)`,
            [unreadable.unit],
          );
          if (unreadable.value !== null)
            await put('b', 'p_dmd_present', t('1:30'), unreadable.value);
        }
        await refresh();

        const report = await send('POST', '/reports/preview', {
          template: 'demand_mdi',
          sources: [{ kind: 'device', id: 'b' }],
          period: 'custom',
          from: t('0:00'),
          to: t('3:00'),
          rollup: 'day',
        });
        expect(report.status).toBeLessThan(300);
        const peak = (report.body.kpis as { label: string; value: string }[])[0]!;
        expect(Number(peak.value.replace(/[^0-9.]/g, ''))).toBe(kw);

        // the route of the dashboard's Demand/MDI gadget, which takes the first key with a maximum
        const route = await send(
          'GET',
          `/devices/b/stats?keys=p_dmd_present,p_dmd_peak,p_total&from=${t('0:00')}&to=${t('3:00')}`,
        );
        const taken = (
          route.body.stats as { unit: string; max: number | null; maxAt: string }[]
        ).find((x) => x.max !== null)!;
        expect(taken.unit === 'W' ? taken.max! / 1000 : taken.max).toBe(kw);
        expect(Date.parse(taken.maxAt)).toBe(Date.parse(t(at)));

        const preview = await send('POST', '/cost/tariff/versions/preview', {
          action: 'create',
          effectiveFrom: '2026-11-01',
          tariff: { ...RATES, mdiRatePerKw: 1500 },
        });
        expect(preview.status).toBe(200);
        const nov = (
          preview.body.months as { month: string; old: { mdi: number }; new: { mdi: number } }[]
        ).find((m) => m.month === '2026-11')!;
        expect([nov.old.mdi, nov.new.mdi]).toEqual([1000 * kw, 1500 * kw]);
      } finally {
        await db.query(
          `DELETE FROM sample_1m WHERE tag_id IN (SELECT id FROM tag WHERE key = 'p_dmd_present')
              OR bucket = $1::timestamptz AND tag_id IN (SELECT id FROM tag WHERE device_id = 'a')`,
          [t('0:45')],
        );
        await db.query(`DELETE FROM tag WHERE key = 'p_dmd_present'`);
        await db.query(`UPDATE tag SET unit = 'kW' WHERE device_id = 'b' AND key = 'p_total'`);
        await refresh();
      }
    },
  );

  it('keeps the no-meter warning when the range only touches a gap', async () => {
    await tree('b');
    await links([['a', 'b', t('1:00'), t('2:00')]]);
    await db.query(`UPDATE device SET enabled = false WHERE id = 'b'`);
    const r = await demand(`from=${t('1:00')}&to=${t('3:00')}`);
    expect(r.sources.deviceIds).toEqual([]);
    expect(r.warnings).toContain('No utility incomer meter found in the hierarchy');
  });

  it('does not list the newest meter of a generator place during a gap', async () => {
    await tree('x');
    await db.query(
      `INSERT INTO app.hierarchy_node (site_id, id, parent_id, kind, name, supply_type, path, depth)
       VALUES ('s1', 'gen', 'root', 'supply', 'gen', 'generator', '/s1/root/gen/', 1)`,
    );
    await db.query(
      `INSERT INTO app.hierarchy_node (site_id, id, parent_id, kind, name, device_id, is_total, path, depth)
       VALUES ('s1', 'gen-meter', 'gen', 'meter', 'gen-meter', 'b', true, '/s1/root/gen/gen-meter/', 2)`,
    );
    await links([['a', 'b', t('1:00'), t('2:00')]]);
    const excluded = async (from: string, to: string) =>
      (await demand(`from=${t(from)}&to=${t(to)}`)).sources.excluded.map(
        (e: { deviceId: string }) => e.deviceId,
      );
    expect(await excluded('1:00', '2:00')).toEqual([]);
    expect(await excluded('0:00', '2:00')).toEqual(['a']);
  });

  it('does not cut the read of the site demand at the link of a feeder', async () => {
    await tree('c');
    await db.query(
      `INSERT INTO app.hierarchy_node (site_id, id, parent_id, kind, name, device_id, is_total, path, depth)
       VALUES ('s1', 'feeder', 'incomer', 'meter', 'feeder', 'b', true, '/s1/grid/incomer/feeder/', 2)`,
    );
    await links([['a', 'b', t('1:00'), t('1:00')]]);
    const read = jest.spyOn(app.get(HistoryRepository), 'demandMinutes');
    await app.get(DemandService).demand({ from: new Date(t('0:00')), to: new Date(t('3:00')) });
    expect(read).toHaveBeenCalledTimes(1);
    read.mockRestore();
  });

  it('costs one more query a request at most', async () => {
    await tree('b');
    await links([['a', 'b', t('1:00'), t('1:00')]]);
    const repo = app.get(StatsService) as unknown as {
      replacements: { list: () => Promise<unknown> };
    };
    const list = jest.spyOn(repo.replacements, 'list');
    const stats = app.get(StatsService);
    const window = [new Date(t('0:00')), new Date(t('3:00'))] as const;
    await stats.stats('x', ['p_total'], ...window);
    await stats.stats('b', ['p_total'], ...window);
    await stats.stats('a', ['p_total'], ...window);
    expect(list).toHaveBeenCalledTimes(1);
    list.mockClear();
    await app.get(DemandService).demand({ from: window[0], to: window[1] });
    await app.get(BillingService).get('s1');
    expect(list).toHaveBeenCalledTimes(2);
    list.mockRestore();
  });
});
