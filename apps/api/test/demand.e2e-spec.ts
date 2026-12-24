import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { DemandService } from '../src/demand/demand.service';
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
           ('d-gen', 's1', 'Generator incomer', 'generic', 61, 'tcp1', true),
           ('d-a', 's1', 'Line A', 'generic', 62, 'tcp1', true),
           ('d-b', 's1', 'Line B', 'generic', 63, 'tcp1', true),
           ('d-nc', 's1', 'No counter', 'generic', 64, 'tcp1', true)`,
      );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES
           ('d-util', 'e_act_del', 'Wh', true), ('d-gen', 'e_act_del', 'Wh', true),
           ('d-a', 'e_act_del', 'Wh', true), ('d-b', 'e_act_del', 'Wh', true)`,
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
      // Two lines of one area, busy at different times. Line A: 120 kW then 60 kW. Line B: 60 kW, its counter is reset
      // at 00:45 (that minute is never used), 180 kW in the second hour.
      await feed('d-a', '2000 * least(i, 60) + 1000 * greatest(0, i - 60)', false);
      await feed(
        'd-b',
        'CASE WHEN i < 45 THEN 1000000 + 1000 * i WHEN i <= 60 THEN 1000 * (i - 45) ELSE 15000 + 3000 * (i - 60) END',
        false,
      );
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
          node('area', 'plant', 'area'),
          node('line-a', 'area', 'meter', { deviceId: 'd-a' }),
          node('line-b', 'area', 'meter', { deviceId: 'd-b' }),
          node('bare', 'plant', 'area'),
          node('nc', 'bare', 'meter', { deviceId: 'd-nc' }),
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
    expect(r.body.intervals).toEqual({ total: 4, measured: 3, skipped: 1, pending: 0 });
    expect(r.body.peak).toMatchObject({
      kw: 120,
      start: '2026-11-10T01:00:00.000Z',
      end: '2026-11-10T01:30:00.000Z',
    });
    expect(r.body.text).toBe('Max demand (30-min) 120.0 kW (1 interval not measured)');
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

  it('one meter, and a node with one meter, give the same figure', async () => {
    const meter = await get(`/demand?${RANGE}&deviceId=d-util`);
    expect(meter.status).toBe(200);
    expect(meter.body.scope).toEqual({ kind: 'meter', deviceId: 'd-util' });
    const node = await get(`/demand?${RANGE}&nodeId=grid`);
    expect(node.body.combine).toBe('coincident');
    expect(node.body.peak).toEqual(meter.body.peak);
    const site = await get(`/demand?${RANGE}&nodeId=plant`);
    expect(site.body.scope).toEqual({ kind: 'site' });
    expect(site.body.peak).toEqual(meter.body.peak);
  });

  it('an area with several meters: the sum of their own peaks; a counter reset loses that interval', async () => {
    const r = await get(`/demand?${RANGE}&nodeId=area&series=true`);
    expect(r.body.sources.deviceIds).toEqual(['d-a', 'd-b']);
    expect(r.body.combine).toBe('sum_of_meter_peaks');
    // A peaks at 120 kW in the first hour, B at 180 kW in the second
    expect(r.body.peak).toEqual({ kw: 300, start: null, end: null });
    expect(r.body.series).toBeNull();
    expect(r.body.lastFinished).toBeNull();
    // 15-minute blocks here: the reset is in the minute 00:44
    expect(r.body.intervals).toEqual({ total: 8, measured: 7, skipped: 1, pending: 0 });
  });

  it('a meter without a kWh counter is never measured and never pending', async () => {
    const r = await get(`/demand?${RANGE}&nodeId=bare`);
    expect(r.body.sources.noCounter).toEqual(['d-nc']);
    expect(r.body.peak).toBeNull();
    expect(r.body.intervals).toEqual({ total: 8, measured: 0, skipped: 8, pending: 0 });
  });

  it('the series and buckets come from the same figures as the range', async () => {
    const r = await get(`/demand?${RANGE}&series=true&by=hour`);
    expect(r.body.series).toHaveLength(8);
    expect(Math.max(...r.body.series.map((p: { kw: number | null }) => p.kw ?? 0))).toBe(
      r.body.peak.kw,
    );
    expect(r.body.buckets.map((b: { peak: { kw: number } }) => b.peak.kw)).toEqual([60, 120]);
    const cut = await get(
      `/demand?${RANGE}&cuts=2026-11-10T00:00:00Z,2026-11-10T01:00:00Z,2026-11-10T02:00:00Z`,
    );
    expect(cut.body.buckets).toEqual(r.body.buckets);
    const alone = await get('/demand?from=2026-11-10T00:00:00Z&to=2026-11-10T01:00:00Z');
    expect(alone.body.peak).toEqual(r.body.buckets[0].peak);
    expect(alone.body.intervals).toEqual(r.body.buckets[0].intervals);
  });

  it('a just-ended interval without its minutes is pending', async () => {
    const q = { from: new Date('2026-11-10T02:00:00Z'), to: new Date('2026-11-10T02:30:00Z') };
    const demand = app.get(DemandService);
    const soon = await demand.demand(q, new Date('2026-11-10T02:16:00Z'));
    expect(soon.intervals).toEqual({ total: 1, measured: 0, skipped: 0, pending: 1 });
    const later = await demand.demand(q, new Date('2026-11-10T02:40:00Z'));
    expect(later.intervals).toEqual({ total: 2, measured: 0, skipped: 2, pending: 0 });
  });

  it('reads 13 months; refuses more, a long series, bad cuts and two scopes', async () => {
    const long = await get('/demand?from=2025-11-01T00:00:00Z&to=2026-12-01T00:00:00Z&by=month');
    expect(long.status).toBe(200);
    expect(long.body.peak.kw).toBe(120);
    expect(long.body.buckets).toHaveLength(14);
    for (const bad of [
      '/demand?from=2025-01-01T00:00:00Z&to=2026-03-01T00:00:00Z',
      '/demand?from=2026-01-01T00:00:00Z&to=2026-03-01T00:00:00Z&series=true',
      `/demand?${RANGE}&cuts=2026-11-10T01:00:00Z`,
      `/demand?${RANGE}&nodeId=grid&deviceId=d-util`,
      '/demand?to=2026-03-01T00:00:00Z',
    ])
      expect((await get(bad)).status).toBe(400);
    expect((await get(`/demand?${RANGE}&deviceId=nope`)).status).toBe(404);
    expect((await get(`/demand?${RANGE}&nodeId=nope`)).status).toBe(404);
  });
});
