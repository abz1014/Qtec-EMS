import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { HistoryRepository } from '../src/history/history.repository';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const node = (
  id: string,
  parentId: string | null,
  kind: string,
  extra: Record<string, unknown> = {},
) => ({ id, parentId, kind, name: `Name ${id}`, ...extra });

/**
 * A retired incomer (F-11). Its last reading is at 01:30, the end of the 01:00 half hour. A minute's energy is the
 * step from its reading to the next one: 1 kWh a minute (60 kW) until 00:59, then 2 kWh a minute (120 kW).
 */
describe('a retirement at the last reading keeps the last half hour (F-11) e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;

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
         VALUES ('d-old', 's1', 'Old incomer', 'generic', 60, 'tcp1', true)`,
      );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES
           ('d-old', 'e_act_del', 'Wh', true), ('d-old', 'p_total', 'W', false)`,
      );
      await c.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT TIMESTAMPTZ '2025-03-10T00:00:00Z' + i * INTERVAL '1 minute', t.id,
                1000 * i + 1000 * greatest(0, i - 59), 0
           FROM generate_series(0, 90) AS i
           CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'd-old' AND key = 'e_act_del') t`,
      );
      await c.query(
        `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
         SELECT TIMESTAMPTZ '2025-03-10T00:00:00Z' + i * INTERVAL '1 minute', t.id, 100, 99, 101, 6, 6, 0
           FROM generate_series(0, 90) AS i
           CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'd-old' AND key = 'p_total') t`,
      );
      await c.query(
        `SELECT ems_compute_energy('2025-03-09T00:00:00Z'::timestamptz, '2025-03-11T00:00:00Z'::timestamptz)`,
      );
      for (const cagg of ['energy_1h', 'energy_1d']) {
        await c.query(
          `CALL refresh_continuous_aggregate('${cagg}', '2025-03-01T00:00:00Z'::timestamptz, '2025-03-25T00:00:00Z'::timestamptz)`,
        );
      }
    } finally {
      await c.end();
    }
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: { 'if-match': '0', 'content-type': 'application/json' },
      payload: JSON.stringify({
        siteId: 's1',
        nodes: [
          node('plant', null, 'site'),
          node('grid', 'plant', 'supply', { supplyType: 'utility' }),
          node('tx', 'grid', 'transformer'),
          node('inc', 'tx', 'meter', { deviceId: 'd-old', isTotal: true }),
        ],
      }),
    });
    expect(put.statusCode).toBe(200);
    // placed while it was live, then taken out of the collector's site file
    const off = new Client({ connectionString: fixture.dsn });
    await off.connect();
    await off.query(`UPDATE device SET enabled = false WHERE id = 'd-old'`);
    await off.end();
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const get = async (url: string): Promise<any> => {
    const res = await app.inject({ method: 'GET', url: `/api/v1${url}` });
    expect(res.statusCode).toBe(200);
    return res.json();
  };
  const retire = async (retiredAt: string) => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/v1/devices/d-old/retirement',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ retiredAt }),
    });
    expect(res.statusCode).toBe(200);
    return res.json().retiredAt as string;
  };
  const demand = () => get('/demand?from=2025-03-10T00:00:00Z&to=2025-03-10T03:00:00Z');

  it('a date exactly at the last reading keeps the last half hour, in demand and in energy', async () => {
    const last = (await get('/devices/d-old/retirement')).lastGoodAt as string;
    expect(last).toBe('2025-03-10T01:30:00.000Z');
    expect(await retire(last)).toBe(last);
    expect((await demand()).peak).toMatchObject({
      kw: 120,
      start: '2025-03-10T01:00:00.000Z',
      end: '2025-03-10T01:30:00.000Z',
    });
    const day = await get(
      '/energy/nodes?tagKey=e_act_del&grain=day&from=2025-03-10T00:00:00Z&to=2025-03-11T00:00:00Z',
    );
    // every step the meter counted: 90 minutes of 1 kWh and 31 of them with 1 kWh more
    expect(day.nodes.find((n: { nodeId: string }) => n.nodeId === 'inc').total).toBe(121);
  });

  it('a date before the last reading does not have that half hour', async () => {
    await retire('2025-03-10T01:29:00.000Z');
    expect((await demand()).peak.kw).toBe(62);
  });

  it('a retired incomer stays on the running bill until its date, and not after it', async () => {
    const bill = async () => (await get('/billing/sites/s1')).connections[0];
    const start = new Date((await bill()).currentBill.start).getTime();
    const startIso = new Date(start).toISOString();
    await retire(new Date(start + 1000).toISOString());
    expect((await bill()).incomerDeviceIds).toEqual(['d-old']);
    await retire(startIso);
    expect((await bill()).incomerDeviceIds).toEqual([]);
  });

  // Run against the database of this file; each adds later days, so the tests above are not touched.
  const withDb = async (work: (c: Client) => Promise<void>) => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await work(c);
    } finally {
      await c.end();
    }
  };
  const compute = async (c: Client) => {
    await c.query(
      `SELECT ems_compute_energy('2025-03-09T00:00:00Z'::timestamptz, '2025-03-25T00:00:00Z'::timestamptz)`,
    );
    for (const cagg of ['energy_1h', 'energy_1d']) {
      await c.query(
        `CALL refresh_continuous_aggregate('${cagg}', '2025-03-01T00:00:00Z'::timestamptz, '2025-03-25T00:00:00Z'::timestamptz)`,
      );
    }
  };
  const suggested = async () =>
    (await get('/devices/d-old/retirement')).lastGoodAt as string | null;
  const peakOfThe12th = async () =>
    (await get('/demand?from=2025-03-12T05:00:00Z&to=2025-03-12T07:00:00Z')).peak;

  it('the last kWh reading a minute after the last analog value is suggested, and keeps demand', async () => {
    // 2025-03-12: 300 kW from 05:00, 600 kW from 06:00; analog values to 06:29, the counter to 06:30
    await withDb(async (c) => {
      await c.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT TIMESTAMPTZ '2025-03-12T05:00:00Z' + i * INTERVAL '1 minute', t.id,
                200000 + 5000 * i + 5000 * greatest(0, i - 60), 0
           FROM generate_series(0, 90) AS i
           CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'd-old' AND key = 'e_act_del') t`,
      );
      await c.query(
        `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
         SELECT TIMESTAMPTZ '2025-03-12T05:00:00Z' + i * INTERVAL '1 minute', t.id, 100, 99, 101, 6, 6, 0
           FROM generate_series(0, 89) AS i
           CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'd-old' AND key = 'p_total') t`,
      );
      await compute(c);
    });
    expect(await suggested()).toBe('2025-03-12T06:30:00.000Z');
    await retire((await suggested())!);
    expect(await peakOfThe12th()).toMatchObject({ kw: 600, start: '2025-03-12T06:00:00.000Z' });
    // one minute earlier, with the meter's readings going on past the date: that half hour is not complete
    await retire('2025-03-12T06:29:00.000Z');
    expect(await peakOfThe12th()).toMatchObject({ kw: 300 });
    // the minutes demand is built from, asked for past the date: none at or after it, though the meter has one
    let tagId = 0;
    await withDb(async (c) => {
      tagId = (await c.query(`SELECT id FROM tag WHERE device_id = 'd-old' AND is_counter`)).rows[0]
        .id as number;
    });
    const minutes = await app
      .get(HistoryRepository)
      .demandMinutes(
        [tagId],
        [0.001],
        new Date('2025-03-12T06:00:00Z'),
        new Date('2025-03-12T07:00:00Z'),
      );
    expect(minutes).toHaveLength(29);
    expect(new Date(minutes.at(-1)!.ms).toISOString()).toBe('2025-03-12T06:28:00.000Z');
  });

  it('a meter with only counters is given a date, and demand is kept to it', async () => {
    await withDb(async (c) => {
      await c.query(
        `DELETE FROM sample_1m WHERE tag_id IN (SELECT id FROM tag WHERE device_id = 'd-old' AND NOT is_counter)`,
      );
      await c.query(`DELETE FROM tag WHERE device_id = 'd-old' AND NOT is_counter`);
    });
    expect(await suggested()).toBe('2025-03-12T06:30:00.000Z');
    await retire((await suggested())!);
    expect(await peakOfThe12th()).toMatchObject({ kw: 600, start: '2025-03-12T06:00:00.000Z' });
  });

  it('a gap over 7 days that ends after the date is not in the totals', async () => {
    // one more reading on 2025-03-22, 500 kWh higher: a gap of 9.7 days, held as unallocated energy
    // (the long-gap rule applies to gaps ending after its start date, so that is set before these readings)
    await withDb(async (c) => {
      await c.query(`UPDATE ems_gap_spread_setting SET effective_from = '2025-01-01T00:00:00Z'`);
      await c.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT TIMESTAMPTZ '2025-03-22T00:00:00Z', tag_id, max(value) + 500000, 0
           FROM counter_reading
          WHERE tag_id IN (SELECT id FROM tag WHERE device_id = 'd-old' AND is_counter)
          GROUP BY tag_id`,
      );
      await compute(c);
    });
    const unallocated = async () =>
      (
        await get(
          '/energy/nodes?tagKey=e_act_del&grain=day&from=2025-03-10T00:00:00Z&to=2025-03-24T00:00:00Z',
        )
      ).nodes.find((n: { nodeId: string }) => n.nodeId === 'inc').unallocated as number | undefined;
    await retire('2025-03-12T06:30:00.000Z');
    expect(await unallocated()).toBeUndefined();
    await retire('2025-03-23T00:00:00.000Z');
    expect(await unallocated()).toBeCloseTo(500, 6);
  });
});
