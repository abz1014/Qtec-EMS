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

  it('rejects a range of more than 32 days and a missing from', async () => {
    expect((await get('/demand?from=2026-01-01T00:00:00Z&to=2026-03-01T00:00:00Z')).status).toBe(
      400,
    );
    expect((await get('/demand?to=2026-03-01T00:00:00Z')).status).toBe(400);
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

  it('two incomers, one retired: it counts only before its date, though it still sends', async () => {
    await setSetting({ demandIntervalMin: 30, demandMethod: 'fixed' });
    await addMeter('d-a');
    await addMeter('d-b');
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
    expect(r.body.intervals).toEqual({ total: 4, measured: 4, skipped: 0 });
    const after = await window('01:00', '02:00');
    expect(after.body.sources.deviceIds).toEqual(['d-a']);
    expect(after.body.peak.kw).toBe(60);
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
    expect(r.body.intervals).toEqual({ total: 2, measured: 2, skipped: 0 });
    expect(r.body.peak.kw).toBe(0);
    expect(r.body.warnings.join(' ')).toContain('counts in MWh');
    // inside the window where the stretch starts: the measured minute before it and the still ones count together
    const first = await get('/demand?from=2026-09-20T00:00:00Z&to=2026-09-20T00:30:00Z');
    expect(first.body.intervals).toEqual({ total: 1, measured: 1, skipped: 0 });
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
