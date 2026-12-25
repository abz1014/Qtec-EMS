import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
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
 * A retired incomer (F-11). Its last reading is at 01:29, the last minute of the 01:00 half hour. 1 kWh a minute
 * (60 kW) until 01:00, then 2 kWh a minute (120 kW), so the peak is in that half hour.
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
         VALUES ('d-old', 's1', 'Old incomer', 'generic', 60, 'tcp1', false)`,
      );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES
           ('d-old', 'e_act_del', 'Wh', true), ('d-old', 'p_total', 'W', false)`,
      );
      await c.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT TIMESTAMPTZ '2025-03-10T00:00:00Z' + i * INTERVAL '1 minute', t.id,
                1000 * i + 1000 * greatest(0, i - 59), 0
           FROM generate_series(0, 89) AS i
           CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'd-old' AND key = 'e_act_del') t`,
      );
      await c.query(
        `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
         SELECT TIMESTAMPTZ '2025-03-10T00:00:00Z' + i * INTERVAL '1 minute', t.id, 100, 99, 101, 6, 6, 0
           FROM generate_series(0, 89) AS i
           CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'd-old' AND key = 'p_total') t`,
      );
      await c.query(
        `SELECT ems_compute_energy('2025-03-09T00:00:00Z'::timestamptz, '2025-03-11T00:00:00Z'::timestamptz)`,
      );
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
          node('inc', 'grid', 'meter', { deviceId: 'd-old', isTotal: true }),
        ],
      }),
    });
    expect(put.statusCode).toBe(200);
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

  it('a date at the last reading is stored as the end of that minute, and its half hour counts', async () => {
    const last = (await get('/devices/d-old/retirement')).lastGoodAt as string;
    expect(last).toBe('2025-03-10T01:29:00.000Z');
    expect(await retire(last)).toBe('2025-03-10T01:30:00.000Z');
    expect((await demand()).peak).toMatchObject({
      kw: 120,
      start: '2025-03-10T01:00:00.000Z',
      end: '2025-03-10T01:30:00.000Z',
    });
  });

  it('a date in any other minute is stored as typed', async () => {
    expect(await retire('2025-03-10T01:28:00.000Z')).toBe('2025-03-10T01:28:00.000Z');
    expect((await demand()).peak.kw).toBe(60);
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
});
