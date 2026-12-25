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
    expect(node.body.peak).toEqual(meter.body.peak);
    const site = await get(`/demand?${RANGE}&nodeId=plant`);
    expect(site.body.scope).toEqual({ kind: 'site' });
    expect(site.body.peak).toEqual(meter.body.peak);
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
    // a pending interval is not a fault: the text does not call it not measured
    expect(soon.text).not.toContain('not measured');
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

  // ---- review round: retirement, two incomers, late data, rollover, still counters, branches without a Total ----

  const sql = async (text: string, params: unknown[] = []) => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      return (await c.query(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  const addMeter = async (id: string, unit = 'Wh', isCounter = true) => {
    await sql(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       SELECT $1, 's1', $1, 'generic', 100 + count(*), 'tcp1', true FROM device`,
      [id],
    );
    await sql(
      `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ($1, 'e_act_del', $2, $3)`,
      [id, unit, isCounter],
    );
  };
  /** Readings every minute from `start` for `count` minutes; `value` is SQL over the minute number i. */
  const readings = (id: string, start: string, count: number, value: string, where = 'true') =>
    sql(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT $2::timestamptz + i * INTERVAL '1 minute', t.id, ${value}, 0
         FROM generate_series(0, $3::int) AS i
         CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = $1) t
        WHERE ${where}`,
      [id, start, count],
    );
  const compute = (from: string, to: string) =>
    sql(`SELECT ems_compute_energy($1::timestamptz, $2::timestamptz)`, [from, to]);
  const saveTree = async (nodes: unknown[]) => {
    const current = await get('/hierarchy');
    const res = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: {
        'if-match': String(current.body.revision),
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ siteId: 's1', nodes }),
    });
    expect(res.statusCode).toBe(200);
    return res.json() as { revision: number };
  };
  const site = node('plant', null, 'site');
  const incomer = (id: string, device: string, supplyType = 'utility') => [
    node(`s-${id}`, 'plant', 'supply', { supplyType }),
    node(`t-${id}`, `s-${id}`, 'transformer'),
    node(`m-${id}`, `t-${id}`, 'meter', { deviceId: device, isTotal: true }),
  ];
  const setSetting = (body: object) =>
    app.inject({
      method: 'PUT',
      url: '/api/v1/settings/site/s1',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(body),
    });

  it('a supply with two incomers adds them minute by minute; a counter reset loses that interval', async () => {
    await saveTree([
      site,
      node('dual', 'plant', 'supply', { supplyType: 'utility' }),
      node('tx-1', 'dual', 'transformer'),
      node('ma', 'tx-1', 'meter', { deviceId: 'd-a', isTotal: true }),
      node('tx-2', 'dual', 'transformer'),
      node('mb', 'tx-2', 'meter', { deviceId: 'd-b', isTotal: true }),
    ]);
    await setSetting({ demandIntervalMin: 15 });
    const r = await get(`/demand?${RANGE}&nodeId=dual&series=true`);
    expect(r.body.sources.deviceIds).toEqual(['d-a', 'd-b']);
    // A 120 kW then 60 kW, B 60 kW then 180 kW: the peak is of the sum (240), not of the two peaks (300)
    expect(r.body.peak.kw).toBe(240);
    expect(r.body.series).toHaveLength(8);
    // the reset is in the minute 00:44
    expect(r.body.intervals).toEqual({ total: 8, measured: 7, skipped: 1, pending: 0 });
  });

  it('an area without its own Total meter shows a dash and says why', async () => {
    await saveTree([
      site,
      node('area', 'plant', 'area'),
      node('line-a', 'area', 'meter', { deviceId: 'd-a' }),
      node('line-b', 'area', 'meter', { deviceId: 'd-b' }),
      node('bare', 'plant', 'area'),
      node('nc', 'bare', 'meter', { deviceId: 'd-nc', isTotal: true }),
    ]);
    const r = await get(`/demand?${RANGE}&nodeId=area`);
    expect(r.body.peak).toBeNull();
    expect(r.body.sources.unmetered).toEqual([{ nodeId: 'area', name: 'Name area' }]);
    expect(r.body.warnings.join(' ')).toContain('no demand figure is given');
    const bare = await get(`/demand?${RANGE}&nodeId=bare`);
    expect(bare.body.sources.noCounter).toEqual(['d-nc']);
    expect(bare.body.intervals).toEqual({ total: 8, measured: 0, skipped: 8, pending: 0 });
  });

  it('two incomers, one retired: it counts only before its date, though it still sends', async () => {
    await setSetting({ demandIntervalMin: 30, demandMethod: 'fixed' });
    await readings('d-a', '2026-11-12T00:00:00Z', 120, '1000 * i');
    await readings('d-b', '2026-11-12T00:00:00Z', 120, '5000 * i');
    await compute('2026-11-12T00:00:00Z', '2026-11-13T00:00:00Z');
    await saveTree([site, ...incomer('a', 'd-a'), ...incomer('b', 'd-b')]);
    const window = (a: string, b: string) =>
      get(`/demand?from=2026-11-12T${a}:00Z&to=2026-11-12T${b}:00Z`);
    expect((await window('00:00', '02:00')).body.peak.kw).toBe(360);
    await sql(`UPDATE device SET enabled = false WHERE id = 'd-b'`);
    await sql(
      `INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('d-b', '2026-11-12T01:00:00Z')`,
    );
    const r = await window('00:00', '02:00');
    expect(r.body.sources.deviceIds).toEqual(['d-a', 'd-b']);
    expect(r.body.peak.kw).toBe(360);
    expect(r.body.lastFinished.kw).toBe(60);
    expect(r.body.intervals).toEqual({ total: 4, measured: 4, skipped: 0, pending: 0 });
    const after = await window('01:00', '02:00');
    expect(after.body.sources.deviceIds).toEqual(['d-a']);
    expect(after.body.peak.kw).toBe(60);
  });

  it('says when a branch lacked a Total meter for only part of the period', async () => {
    await saveTree([
      site,
      ...incomer('a', 'd-a'),
      node('hall', 'plant', 'area'),
      node('m-hall', 'hall', 'meter', { deviceId: 'd-b', isTotal: true }),
      node('m-light', 'hall', 'meter', { deviceId: 'd-gen' }),
    ]);
    const r = await get('/demand?from=2026-11-12T00:00:00Z&to=2026-11-12T02:00:00Z');
    expect(r.body.intervals).toEqual({ total: 4, measured: 2, skipped: 2, pending: 0 });
    expect(r.body.peak.kw).toBe(360);
    expect(r.body.warnings.join(' ')).toContain(
      'no demand figure for the time without a Total meter',
    );
  });

  it('two live incomers: a minute one of them lacks is never made up by the other', async () => {
    await addMeter('d-x');
    await addMeter('d-y');
    await readings('d-x', '2026-11-14T00:00:00Z', 30, '1000 * i');
    await readings('d-y', '2026-11-14T00:00:00Z', 30, '1000 * i');
    await compute('2026-11-14T00:00:00Z', '2026-11-15T00:00:00Z');
    await saveTree([site, ...incomer('x', 'd-x'), ...incomer('y', 'd-y')]);
    const range = '/demand?from=2026-11-14T00:00:00Z&to=2026-11-14T00:30:00Z';
    expect((await get(range)).body.peak.kw).toBe(120);
    const tag = (d: string) => `(SELECT id FROM tag WHERE device_id = '${d}')`;
    await sql(
      `DELETE FROM energy_1m WHERE bucket = '2026-11-14T00:10:00Z' AND tag_id = ${tag('d-y')}`,
    );
    expect((await get(range)).body.peak).toBeNull();
    // the other incomer covering that minute twice must not count as two incomers
    await sql(
      `UPDATE energy_1m SET span_minutes = 2
        WHERE bucket = '2026-11-14T00:09:00Z' AND tag_id = ${tag('d-x')}`,
    );
    expect((await get(range)).body.peak).toBeNull();
  });

  it('a still stretch that begins exactly at the window start counts', async () => {
    await addMeter('d-edge');
    await saveTree([site, ...incomer('e', 'd-edge')]);
    await sql(
      `UPDATE ems_gap_spread_setting SET enabled = true, effective_from = '2026-01-01T00:00:00Z'`,
    );
    await sql(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT x.time, t.id, 5, 0
         FROM (VALUES (TIMESTAMPTZ '2026-10-01T00:00:00Z'),
                      (TIMESTAMPTZ '2026-10-02T00:00:00Z')) AS x(time)
         CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'd-edge') t`,
    );
    await compute('2026-10-01T00:00:00Z', '2026-10-03T00:00:00Z');
    const r = await get('/demand?from=2026-10-01T00:00:00Z&to=2026-10-01T00:30:00Z');
    expect(r.body.intervals).toMatchObject({ total: 1, measured: 1, skipped: 0 });
    expect(r.body.peak.kw).toBe(0);
  });

  it('a utility incomer without a kWh counter withholds the figure', async () => {
    await addMeter('d-nct', 'Wh', false);
    await saveTree([site, ...incomer('a', 'd-a'), ...incomer('n', 'd-nct')]);
    const r = await get('/demand?from=2026-11-12T00:00:00Z&to=2026-11-12T01:00:00Z');
    expect(r.body.sources.noCounter).toEqual(['d-nct']);
    expect(r.body.peak).toBeNull();
    expect(r.body.intervals.skipped).toBe(2);
    expect(r.body.warnings.join(' ')).toContain('no usable "e_act_del" kWh counter');
  });

  it('a branch without a Total meter gives no figure and is named', async () => {
    await saveTree([
      site,
      ...incomer('a', 'd-a'),
      node('hall', 'plant', 'area'),
      node('m-hall', 'hall', 'meter', { deviceId: 'd-b' }),
    ]);
    const r = await get('/demand?from=2026-11-12T00:00:00Z&to=2026-11-12T00:30:00Z');
    expect(r.body.peak).toBeNull();
    expect(r.body.sources.unmetered).toEqual([{ nodeId: 'hall', name: 'Name hall' }]);
    expect(r.body.warnings.join(' ')).toContain('"Name hall" has meters but no Total meter');
  });

  it('says when a site Total meter may include generator energy', async () => {
    await saveTree([
      site,
      node('main', 'plant', 'meter', { deviceId: 'd-a', isTotal: true }),
      ...incomer('g', 'd-gen', 'generator'),
    ]);
    const r = await get('/demand?from=2026-11-12T00:00:00Z&to=2026-11-12T00:30:00Z');
    expect(r.body.peak.kw).toBe(60);
    expect(r.body.warnings.join(' ')).toContain('may include generator energy');
  });

  it('late data turns a skipped interval into a measured one; a rollover minute does not count', async () => {
    await addMeter('d-late');
    await saveTree([site, ...incomer('l', 'd-late')]);
    const range = '/demand?from=2026-11-13T00:00:00Z&to=2026-11-13T00:30:00Z';
    await readings('d-late', '2026-11-13T00:00:00Z', 30, '1000 * i', 'i NOT IN (10, 11, 12)');
    await compute('2026-11-13T00:00:00Z', '2026-11-14T00:00:00Z');
    expect((await get(range)).body.intervals.skipped).toBe(1);
    await readings('d-late', '2026-11-13T00:00:00Z', 30, '1000 * i', 'i IN (10, 11, 12)');
    await compute('2026-11-13T00:00:00Z', '2026-11-14T00:00:00Z');
    expect((await get(range)).body.peak.kw).toBe(60);
    await sql(
      `UPDATE energy_1m SET status = 3
        WHERE bucket = '2026-11-13T00:05:00Z'
          AND tag_id = (SELECT id FROM tag WHERE device_id = 'd-late')`,
    );
    expect((await get(range)).body.peak).toBeNull();
  });

  it('a counter that stood still is measured zero, also when the stretch began 50 days before', async () => {
    await addMeter('d-still', 'MWh');
    await saveTree([site, ...incomer('s', 'd-still')]);
    await sql(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT x.time, t.id, x.value, 0
         FROM (VALUES (TIMESTAMPTZ '2026-09-20T00:00:00Z', 1),
                      (TIMESTAMPTZ '2026-09-20T00:01:00Z', 2),
                      (TIMESTAMPTZ '2026-11-20T00:00:00Z', 2)) AS x(time, value)
         CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'd-still') t`,
    );
    // a still stretch is a measured zero only where gap spreading is on (0021)
    await sql(
      `UPDATE ems_gap_spread_setting SET enabled = true, effective_from = '2026-01-01T00:00:00Z'`,
    );
    await compute('2026-09-20T00:00:00Z', '2026-11-21T00:00:00Z');
    const r = await get('/demand?from=2026-11-10T00:00:00Z&to=2026-11-10T01:00:00Z');
    expect(r.body.intervals).toEqual({ total: 2, measured: 2, skipped: 0, pending: 0 });
    expect(r.body.peak.kw).toBe(0);
    expect(r.body.warnings.join(' ')).toContain('counts in MWh');
    // inside the window where the stretch starts: the measured minute before it and the still ones count together
    const first = await get('/demand?from=2026-09-20T00:00:00Z&to=2026-09-20T00:30:00Z');
    expect(first.body.intervals).toEqual({ total: 1, measured: 1, skipped: 0, pending: 0 });
    expect(first.body.peak.kw).toBe(2000);
  });

  it('a MWh meter saved in Wh (counter_factor, F-5) still warns that its steps are too coarse', async () => {
    await addMeter('d-mwh', 'Wh');
    await saveTree([site, ...incomer('f', 'd-mwh')]);
    const range = '/demand?from=2026-11-14T00:00:00Z&to=2026-11-14T01:00:00Z';
    const factor = (f: string) =>
      sql(
        `UPDATE tag SET meta = jsonb_build_object('counter_factor', $1::text) WHERE device_id = 'd-mwh'`,
        [f],
      );
    await factor('100000'); // one register step is 100 kWh
    expect((await get(range)).body.warnings.join(' ')).not.toContain('counts in MWh');
    await factor('1000000'); // one register step is 1 MWh
    expect((await get(range)).body.warnings.join(' ')).toContain('counts in MWh');
  });

  it('a held or rejected reading leaves its interval not measured; an accepted jump counts', async () => {
    await setSetting({ demandIntervalMin: 30, demandMethod: 'fixed' });
    await sql(`UPDATE energy_guard_setting SET effective_from = '2026-01-01T00:00:00Z'`);
    await addMeter('d-bad');
    await addMeter('d-jump');
    // 60 kW. d-bad: one wrong reading at 00:10. d-jump: 500 kWh more from 00:40 on, far above 5000 kW x 1.5 a minute
    await readings(
      'd-bad',
      '2026-11-14T00:00:00Z',
      60,
      '1000 * i + CASE WHEN i = 10 THEN 900000000 ELSE 0 END',
    );
    await readings(
      'd-jump',
      '2026-11-14T00:00:00Z',
      60,
      '1000 * i + CASE WHEN i >= 40 THEN 500000 ELSE 0 END',
    );
    await compute('2026-11-14T00:00:00Z', '2026-11-15T00:00:00Z');
    const demand = async (incomerId: string, device: string) => {
      await saveTree([site, ...incomer(incomerId, device)]);
      const r = await get('/demand?from=2026-11-14T00:00:00Z&to=2026-11-14T01:00:00Z&series=true');
      return r.body.series.map((x: { kw: number | null }) => x.kw);
    };
    const review = (device: string, decision: string, rejectCurrent: boolean) =>
      sql(
        `SELECT ems_energy_review(tag_id, prev_time, $2, CASE WHEN $3::boolean THEN cur_time END, 'installer', 'test')
           FROM energy_held WHERE tag_id = (SELECT id FROM tag WHERE device_id = $1)`,
        [device, decision, rejectCurrent],
      );
    const recount = () => sql(`CALL ems_late_data_job(0, '{}'::jsonb)`);

    expect(await demand('bad', 'd-bad')).toEqual([null, 60]);
    expect(await demand('jump', 'd-jump')).toEqual([60, null]);

    // rejected: the minutes around the wrong reading become estimates, which never set a figure
    await review('d-bad', 'reject', true);
    await review('d-jump', 'accept', false);
    await recount();
    expect(await demand('bad', 'd-bad')).toEqual([null, 60]);
    // accepted: the jump is real energy of a measured minute, so it is in the demand figure
    expect(await demand('jump', 'd-jump')).toEqual([60, 1060]);
  });

  it('a retirement exactly at the last reading keeps the last half hour, 15 and 30, fixed and sliding', async () => {
    await addMeter('d-end');
    await saveTree([site, ...incomer('e', 'd-end')]);
    // the last reading is at 01:00: the energy of the minute 00:59 is the step up to it
    await readings('d-end', '2026-11-15T00:00:00Z', 60, '1000 * i');
    await compute('2026-11-15T00:00:00Z', '2026-11-16T00:00:00Z');
    await sql(`UPDATE device SET enabled = false WHERE id = 'd-end'`);
    const retiredAt = async (at: string) => {
      await sql(
        `INSERT INTO app.device_retirement (device_id, retired_at, set_by) VALUES ('d-end', $1, 'test')
         ON CONFLICT (device_id) DO UPDATE SET retired_at = excluded.retired_at`,
        [at],
      );
    };
    const measured = async () => {
      const r = await get('/demand?from=2026-11-15T00:00:00Z&to=2026-11-15T02:00:00Z&series=true');
      const last = r.body.series.filter((x: { kw: number | null }) => x.kw !== null).at(-1);
      return [last.end.slice(11, 16), last.kw, r.body.intervals.pending];
    };
    // one minute before the last reading, at it, one minute after it
    const cases = [
      ['00:59', { '30 fixed': '00:30', '15 fixed': '00:45', sliding: '00:59' }],
      ['01:00', { '30 fixed': '01:00', '15 fixed': '01:00', sliding: '01:00' }],
      ['01:01', { '30 fixed': '01:00', '15 fixed': '01:00', sliding: '01:00' }],
    ] as const;
    for (const demandMethod of ['fixed', 'sliding']) {
      for (const demandIntervalMin of [15, 30]) {
        await setSetting({ demandIntervalMin, demandMethod });
        const key =
          demandMethod === 'sliding' ? 'sliding' : (`${demandIntervalMin} fixed` as '15 fixed');
        for (const [at, ends] of cases) {
          await retiredAt(`2026-11-15T${at}:00Z`);
          expect([demandMethod, demandIntervalMin, at, ...(await measured())]).toEqual([
            demandMethod,
            demandIntervalMin,
            at,
            ends[key],
            60,
            0,
          ]);
        }
      }
    }
    await setSetting({ demandIntervalMin: 30, demandMethod: 'fixed' });
  });

  it('a meter or node of another site is not found', async () => {
    await sql(`INSERT INTO site (id, name) VALUES ('s2', 'Other site')`);
    try {
      for (const q of ['deviceId=d-util', 'nodeId=grid', 'nodeId=inc-util'])
        expect((await get(`/demand?${RANGE}&siteId=s2&${q}`)).status).toBe(404);
      expect((await get(`/demand?${RANGE}&siteId=s1&deviceId=d-util`)).status).toBe(200);
    } finally {
      await sql(`DELETE FROM site WHERE id = 's2'`);
    }
  });

  it('time before the first reading is not counted; a retired meter alone ends at its date', async () => {
    await setSetting({ demandIntervalMin: 30, demandMethod: 'fixed' });
    await addMeter('d-first');
    await addMeter('d-younger');
    await readings('d-first', '2026-11-17T10:00:00Z', 120, '1000 * i');
    await readings('d-younger', '2026-11-17T11:00:00Z', 60, '1000 * i');
    await compute('2026-11-17T00:00:00Z', '2026-11-18T00:00:00Z');
    await saveTree([site, ...incomer('f1', 'd-first')]);
    const range = 'from=2026-11-01T00:00:00Z&to=2026-11-17T12:00:00Z';
    const alone = await get(`/demand?${range}&deviceId=d-first&series=false`);
    expect(alone.body.intervals).toEqual({ total: 4, measured: 4, skipped: 0, pending: 0 });
    const cut = await get(
      `/demand?${range}&deviceId=d-first&cuts=2026-11-17T10:00:00Z,2026-11-17T10:45:00Z,2026-11-17T12:00:00Z`,
    );
    expect(
      cut.body.buckets.map((b: { intervals: { total: number } }) => b.intervals.total),
    ).toEqual([1, 2]);
    expect(cut.body.warnings).toContain(
      '1 interval crosses the end of a day or period and is counted in none of them',
    );
    // two incomers of different age: the time of the older one alone stays "not measured", as before
    await saveTree([site, ...incomer('f1', 'd-first'), ...incomer('f2', 'd-younger')]);
    expect((await get(`/demand?${range}`)).body.intervals).toEqual({
      total: 4,
      measured: 2,
      skipped: 2,
      pending: 0,
    });
    await sql(`UPDATE device SET enabled = false WHERE id = 'd-first'`);
    await sql(
      `INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('d-first', '2026-11-17T11:00:00Z')`,
    );
    const retired = await get(`/demand?${range}&deviceId=d-first`);
    expect(retired.body.intervals).toEqual({ total: 2, measured: 2, skipped: 0, pending: 0 });
  });

  it('no minute is lost where one month read ends and the next begins', async () => {
    await addMeter('d-long');
    await saveTree([site, ...incomer('lg', 'd-long')]);
    // 63 days: two edges between the reads of 31 days
    await readings('d-long', '2026-08-01T00:00:00Z', 63 * 1440, '1000 * i');
    await compute('2026-08-01T00:00:00Z', '2026-10-04T00:00:00Z');
    const r = await get('/demand?from=2026-08-01T00:00:00Z&to=2026-10-03T00:00:00Z');
    expect(r.body.intervals).toEqual({ total: 3024, measured: 3024, skipped: 0, pending: 0 });
  });

  it('a period that can never be measured is not waited for', async () => {
    await saveTree([site, ...incomer('nc', 'd-nc')]);
    const to = new Date('2026-11-10T03:00:00Z');
    const r = await app
      .get(DemandService)
      .demand({ from: new Date('2026-11-10T02:00:00Z'), to }, new Date(to.getTime() + 60_000));
    expect(r.intervals).toEqual({ total: 2, measured: 0, skipped: 2, pending: 0 });
  });

  it('a rejected first reading does not set the start', async () => {
    await setSetting({ demandIntervalMin: 30, demandMethod: 'fixed' });
    await sql(`UPDATE energy_guard_setting SET effective_from = '2026-01-01T00:00:00Z'`);
    await addMeter('d-rej');
    await saveTree([site, ...incomer('rj', 'd-rej')]);
    // one wrong reading on 10 July, the real ones from 20 July
    await readings('d-rej', '2026-07-10T00:00:00Z', 0, '1');
    await readings('d-rej', '2026-07-20T00:00:00Z', 1440, '3000000000000 + 1000 * i');
    await compute('2026-07-10T00:00:00Z', '2026-07-22T00:00:00Z');
    const q = '/demand?from=2026-07-01T00:00:00Z&to=2026-07-21T00:00:00Z&deviceId=d-rej';
    expect((await get(q)).body.countsFrom).toBe('2026-07-10T00:00:00.000Z');
    await sql(
      `SELECT ems_energy_review(tag_id, prev_time, 'reject', prev_time, 'installer', 'wrong reading')
         FROM energy_held WHERE tag_id = (SELECT id FROM tag WHERE device_id = 'd-rej')`,
    );
    await sql(`CALL ems_late_data_job(0, '{}'::jsonb)`);
    const r = await get(q);
    expect(r.body.countsFrom).toBe('2026-07-20T00:00:00.000Z');
    expect(r.body.intervals).toEqual({ total: 48, measured: 48, skipped: 0, pending: 0 });
  });

  it('a new meter still counts the gap after the meter retired before the asked time', async () => {
    await addMeter('d-may');
    await addMeter('d-june');
    await readings('d-may', '2026-05-30T00:00:00Z', 60, '1000 * i');
    await readings('d-june', '2026-06-02T00:00:00Z', 60, '1000 * i');
    await compute('2026-05-30T00:00:00Z', '2026-06-03T00:00:00Z');
    await saveTree([site, ...incomer('old', 'd-may'), ...incomer('new', 'd-june')]);
    await sql(`UPDATE device SET enabled = false WHERE id = 'd-may'`);
    await sql(
      `INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('d-may', '2026-05-31T00:00:00Z')`,
    );
    // June 1 had no meter reading anything: a real gap, not time before the start
    const r = await get('/demand?from=2026-06-01T00:00:00Z&to=2026-06-02T00:00:00Z');
    expect(r.body.countsFrom).toBe('2026-05-30T00:00:00.000Z');
    expect(r.body.intervals).toEqual({ total: 48, measured: 0, skipped: 48, pending: 0 });
  });

  it('a bad reading does not set the start, and a day cut before the start is not mentioned', async () => {
    await addMeter('d-q');
    await saveTree([site, ...incomer('q', 'd-q')]);
    await sql(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT '2026-06-10T08:00:00Z', id, 1, 2 FROM tag WHERE device_id = 'd-q'`,
    );
    await readings('d-q', '2026-06-10T10:00:00Z', 60, '1000 * i');
    await compute('2026-06-10T00:00:00Z', '2026-06-11T00:00:00Z');
    const r = await get(
      '/demand?from=2026-06-10T00:00:00Z&to=2026-06-10T11:00:00Z&deviceId=d-q' +
        '&cuts=2026-06-10T00:00:00Z,2026-06-10T09:15:00Z,2026-06-10T11:00:00Z',
    );
    expect(r.body.countsFrom).toBe('2026-06-10T10:00:00.000Z');
    expect(r.body.intervals.total).toBe(2);
    expect(r.body.warnings.join(' ')).not.toContain('crosses');
  });

  it('a site whose new meter has no reading says so and counts nothing', async () => {
    await addMeter('d-none');
    await saveTree([site, ...incomer('no', 'd-none')]);
    const r = await get(`/demand?${RANGE}`);
    expect(r.body.countsFrom).toBeNull();
    expect(r.body.intervals).toEqual({ total: 0, measured: 0, skipped: 0, pending: 0 });
    expect(r.body.peak).toBeNull();
    expect(r.body.warnings).toContain('No reading has been received yet');
  });

  it('sliding is stored, read back and named; another interval is refused', async () => {
    expect((await setSetting({ demandMethod: 'sliding' })).statusCode).toBe(200);
    expect((await get('/settings/site/s1')).body.demandMethod).toBe('sliding');
    const r = await get('/demand?from=2026-11-12T00:00:00Z&to=2026-11-12T01:00:00Z');
    expect(r.body.label).toBe('Max demand (30-min sliding)');
    expect((await setSetting({ demandIntervalMin: 20 })).statusCode).toBe(400);
    await setSetting({ demandMethod: 'fixed' });
  });

  it('a save that changes only the supply type raises the revision and is stored', async () => {
    const first = await saveTree([site, ...incomer('a', 'd-a')]);
    const second = await saveTree([site, ...incomer('a', 'd-a', 'solar')]);
    expect(second.revision).toBe(first.revision + 1);
    const tree = await get('/hierarchy');
    expect(tree.body.nodes.find((n: { id: string }) => n.id === 's-a').supplyType).toBe('solar');
  });
});
