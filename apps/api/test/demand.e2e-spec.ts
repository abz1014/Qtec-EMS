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

const RANGE = 'from=2026-11-10T00:00:00Z&to=2026-11-10T02:00:00Z';

/** Demand from the kWh counters (F-2, owner answers A1-A9): utility incomers only, complete intervals only. */
describe('demand e2e (F-2)', () => {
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
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled) VALUES
           ('d-util', 's1', 'Utility incomer', 'generic', 60, 'tcp1', true),
           ('d-gen', 's1', 'Generator incomer', 'generic', 61, 'tcp1', true)`,
      );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES
           ('d-util', 'e_act_del', 'Wh', true), ('d-gen', 'e_act_del', 'Wh', true)`,
      );
      // Utility: 1 kWh a minute (60 kW) for the first hour, 2 kWh a minute (120 kW) after it. Readings 00:41-00:43 are
      // missing, so the 00:30 block holds estimated minutes. Generator: 5 kWh a minute, never counted.
      const feed = (dev: string, sqlValue: string, skip: boolean) =>
        c.query(
          `INSERT INTO counter_reading (time, tag_id, value, quality)
           SELECT TIMESTAMPTZ '2026-11-10T00:00:00Z' + i * INTERVAL '1 minute', t.id, ${sqlValue}, 0
             FROM generate_series(0, 120) AS i
             CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = $1 AND key = 'e_act_del') t
            WHERE NOT ($2::boolean AND i IN (41, 42, 43))`,
          [dev, skip],
        );
      await feed('d-util', '1000 * i + 1000 * greatest(0, i - 60)', true);
      await feed('d-gen', '5000 * i', false);
      await c.query(
        `SELECT ems_compute_energy('2026-11-09T00:00:00Z'::timestamptz, '2026-11-11T00:00:00Z'::timestamptz)`,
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
          node('tx-grid', 'grid', 'transformer'),
          node('inc-util', 'tx-grid', 'meter', { deviceId: 'd-util', isTotal: true }),
          node('diesel', 'plant', 'supply', { supplyType: 'generator' }),
          node('tx-gen', 'diesel', 'transformer'),
          node('inc-gen', 'tx-gen', 'meter', { deviceId: 'd-gen', isTotal: true }),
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
  const get = async (url: string): Promise<{ status: number; body: any }> => {
    const res = await app.inject({ method: 'GET', url: `/api/v1${url}` });
    return { status: res.statusCode, body: res.json() };
  };

  it('keeps the supply type of a supply', async () => {
    const r = await get('/hierarchy');
    expect(r.body.nodes.find((n: { id: string }) => n.id === 'diesel').supplyType).toBe(
      'generator',
    );
    expect(r.body.nodes.find((n: { id: string }) => n.id === 'grid').supplyType).toBe('utility');
  });

  it('a supply type on a node that is not a supply is refused', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: { 'if-match': '1', 'content-type': 'application/json' },
      payload: JSON.stringify({
        siteId: 's1',
        nodes: [node('plant', null, 'site', { supplyType: 'solar' })],
      }),
    });
    expect(res.statusCode).toBe(422);
  });

  it('30-minute fixed blocks, utility incomer only, the block with estimated minutes is not measured', async () => {
    const r = await get(`/demand?${RANGE}`);
    expect(r.status).toBe(200);
    expect(r.body.sources.deviceIds).toEqual(['d-util']);
    expect(r.body.sources.excluded).toEqual([{ deviceId: 'd-gen', supplyType: 'generator' }]);
    expect(r.body.label).toBe('Max demand (30-min)');
    expect(r.body.intervals).toEqual({ total: 4, measured: 3, skipped: 1 });
    expect(r.body.peak).toMatchObject({
      kw: 120,
      start: '2026-11-10T01:00:00.000Z',
      end: '2026-11-10T01:30:00.000Z',
    });
    expect(r.body.text).toBe('Max demand (30-min) 120 kW (1 interval not measured)');
    expect(r.body.meterCheck.status).toBe('not_comparable');
  });

  it('the interval and method are a site setting', async () => {
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/settings/site/s1',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ demandIntervalMin: 15 }),
    });
    expect(put.statusCode).toBe(200);
    const r = await get(`/demand?${RANGE}`);
    expect(r.body.label).toBe('Max demand (15-min)');
    expect(r.body.intervals.total).toBe(8);
    // the missing readings sit in 00:30-00:45 only: one 15-minute block is lost, not two
    expect(r.body.intervals.skipped).toBe(1);
    expect(r.body.peak.kw).toBe(120);
  });

  it('rejects a range of more than 32 days and a missing from', async () => {
    expect((await get('/demand?from=2026-01-01T00:00:00Z&to=2026-03-01T00:00:00Z')).status).toBe(
      400,
    );
    expect((await get('/demand?to=2026-03-01T00:00:00Z')).status).toBe(400);
  });
});
