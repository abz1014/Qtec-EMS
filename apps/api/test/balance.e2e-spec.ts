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

describe('energy balance e2e', () => {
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
           ('b-inc', 's1', 'Incomer', 'generic', 50, 'tcp1', true),
           ('b-f1', 's1', 'Feeder one', 'generic', 51, 'tcp1', true),
           ('b-f2', 's1', 'Feeder two', 'generic', 52, 'tcp1', false)`, // f2 is retired: never counted (owner decision 2026-12-04)
      );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES
           ('b-inc', 'e_import', 'Wh', true), ('b-f1', 'e_import', 'Wh', true),
           ('b-f2', 'e_import', 'Wh', true),
           ('b-inc', 'e_act_del', 'Wh', true), ('b-f1', 'e_act_del', 'Wh', true),
           ('b-f2', 'e_act_del', 'Wh', true)`,
      );
      // Karachi day 2025-03-11 (19:00Z .. 19:00Z): +10 / +6 / +3 Wh per minute.
      // Karachi day 2025-03-12: only incomer and f1 report (f2 has a gap).
      // One continuous counter per device from 2025-03-10T19:00Z, one reading per minute.
      const feed = (dev: string, rate: number, minutes: number, key = 'e_import') =>
        c.query(
          `INSERT INTO counter_reading (time, tag_id, value, quality)
           SELECT TIMESTAMPTZ '2025-03-10T19:00:00Z' + i * INTERVAL '1 minute', t.id,
                  1000 + $2::int * i, 0
             FROM generate_series(0, $3::int) AS i
             CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = $1 AND key = $4) t`,
          [dev, rate, minutes, key],
        );
      await feed('b-inc', 10, 2880);
      await feed('b-f1', 6, 2880);
      await feed('b-f2', 3, 1440);
      // The default balance tag (e_act_del) at twice the rate, so the source of the numbers is visible.
      await feed('b-inc', 20, 2880, 'e_act_del');
      await feed('b-f1', 12, 2880, 'e_act_del');
      await feed('b-f2', 6, 1440, 'e_act_del');
      await c.query(
        `SELECT ems_compute_energy('2025-03-10T00:00:00Z'::timestamptz, '2025-03-14T00:00:00Z'::timestamptz)`,
      );
      for (const cagg of ['energy_1h', 'energy_1d']) {
        await c.query(
          `CALL refresh_continuous_aggregate('${cagg}', '2025-03-01T00:00:00Z'::timestamptz, '2025-03-20T00:00:00Z'::timestamptz)`,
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
          node('incomer', 'plant', 'meter', { deviceId: 'b-inc', isTotal: true }),
          node('feed-1', 'plant', 'feeder'),
          node('f1-meter', 'feed-1', 'meter', { deviceId: 'b-f1' }),
          node('f2-meter', 'plant', 'meter', { deviceId: 'b-f2' }),
          node('lonely', 'plant', 'area'),
          node('lonely-m', 'lonely', 'meter', { deviceId: 'mtr-10' }),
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
  const DAY1 = 'from=2025-03-10T19:00:00Z&to=2025-03-11T19:00:00Z&grain=day';

  it('without tagKey the balance reads e_act_del (the default), not e_import and not missing', async () => {
    const r = await get(`/nodes/plant/energy-balance?${DAY1}`);
    expect(r.status).toBe(200);
    expect(r.body.tagKey).toBe('e_act_del');
    // Only the fixture's unrelated device (mtr-10, seeded with e_import only) lacks the tag.
    expect(r.body.warnings).toEqual(['device "mtr-10" has no tag "e_act_del"']);
    expect(r.body.incomer).toMatchObject({ deviceIds: ['b-inc'] });
    expect(r.body.series).toHaveLength(1);
    // Twice the e_import numbers (14.4 / 8.64 kWh; the retired f2 is not counted): they come from the
    // e_act_del counters. children = f1 only: 17.28, residual 28.8 - 17.28 = 11.52 in the bucket (unchanged).
    expect(r.body.series[0]).toMatchObject({
      incomerKwh: 28.8,
      childrenKwh: 17.28,
      residualKwh: 11.52,
      byChild: [17.28, null],
    });
    expect(r.body.series[0].quality).not.toBe('missing');
    expect(r.body.summary.quality).not.toBe('missing');
    // 'lonely' (mtr-10) is metered but has no data in the period: the summary remainder is a dash (OD-11), the
    // sums are those of the meters with data over the whole period
    expect(r.body.summary).toMatchObject({
      incomerKwh: 28.8,
      childrenKwh: 17.28,
      residualKwh: null,
      residualPct: null,
    });
    expect(r.body.coverage).toMatchObject({ expected: 3, withData: 2 });
    expect(r.body.coverage.missing).toEqual([
      { id: 'mtr-10', name: 'Name lonely-m', reason: expect.any(String) },
    ]);
  });

  it('incomer = sum of feeders, residual 40 % (the retired meter is not counted)', async () => {
    const r = await get(`/nodes/plant/energy-balance?${DAY1}&tagKey=e_import`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      siteId: 's1',
      nodeId: 'plant',
      tagKey: 'e_import',
      grain: 'day',
      incomer: { nodeId: 'incomer', deviceIds: ['b-inc'] },
    });
    expect(
      r.body.children.map((c: { nodeId: string; kind: string }) => [c.nodeId, c.kind]),
    ).toEqual([
      ['feed-1', 'children_sum'],
      ['lonely', 'children_sum'], // f2-meter is retired: not a child at all
    ]);
    // lonely's meter (mtr-10) has a tag but no readings: no warning, the bucket is just partial.
    expect(r.body.warnings).toEqual([]);
    expect(r.body.series).toEqual([
      {
        ts: '2025-03-10T19:00:00.000Z',
        incomerKwh: 14.4,
        childrenKwh: 8.64, // f1 only: the retired f2 (4.32) is not counted
        residualKwh: 5.76,
        residualPct: 40,
        byChild: [8.64, null],
        quality: 'partial', // 'lonely' is metered but has no data
        incomerEstimatedKwh: 0, // no gap in the seeded readings
        childrenEstimatedKwh: 0,
      },
    ]);
    // period level (OD-11): 'lonely' has no data, so the summary remainder is a dash; the sums are kept
    expect(r.body.summary).toMatchObject({
      incomerKwh: 14.4,
      childrenKwh: 8.64,
      residualKwh: null,
      residualPct: null,
      coveredBuckets: 1,
      totalBuckets: 1,
      incomerEstimatedKwh: 0,
      childrenEstimatedKwh: 0,
      estimatedPct: 0,
    });
  });

  // the meters below report every minute from 2025-03-10T19:00Z for 48 h
  it('F-10: a period from 06:00 with day grain: meters with all their data are not missing (rows cut at the start)', async () => {
    const r = await get(
      '/nodes/plant/energy-balance?from=2025-03-11T01:00:00Z&to=2025-03-12T01:00:00Z&grain=day&tagKey=e_import',
    );
    expect(r.status).toBe(200);
    expect(r.body.coverage.missing.map((m: { id: string }) => m.id)).toEqual(['mtr-10']);
    expect(r.body.coverage.low).toBeUndefined();
  });

  it('F-10: a period from mid-month with month grain: meters with all their data are not missing', async () => {
    const r = await get(
      '/nodes/plant/energy-balance?from=2025-03-11T07:00:00Z&to=2025-03-12T19:00:00Z&grain=month&tagKey=e_import',
    );
    expect(r.status).toBe(200);
    expect(r.body.coverage.missing.map((m: { id: string }) => m.id)).toEqual(['mtr-10']);
    expect(r.body.coverage.low).toBeUndefined();
  });

  it('hour grain, balance of a sub-node, and a custom tag', async () => {
    const h = await get(
      '/nodes/plant/energy-balance?from=2025-03-10T19:00:00Z&to=2025-03-10T21:00:00Z&grain=hour&tagKey=e_import',
    );
    expect(h.body.series).toHaveLength(2);
    expect(h.body.series[0]).toMatchObject({ incomerKwh: 0.6, childrenKwh: 0.36, residualPct: 40 });

    const sub = await get(`/nodes/feed-1/energy-balance?${DAY1}&tagKey=e_import`);
    expect(sub.status).toBe(200);
    expect(sub.body.incomer).toBeNull();
    expect(sub.body.series[0]).toMatchObject({
      childrenKwh: 8.64,
      residualKwh: null,
      quality: 'missing',
    });
    expect(sub.body.warnings[0]).toContain('no total meter');

    const none = await get(`/nodes/plant/energy-balance?${DAY1}&tagKey=e_export`);
    expect(none.status).toBe(200);
    expect(none.body.series).toEqual([]);
    expect(none.body.summary.quality).toBe('missing');
  });

  it('a day where a feeder has no data is flagged partial; the bucket keeps its residual, the summary remainder is a dash', async () => {
    const r = await get(
      '/nodes/plant/energy-balance?from=2025-03-11T19:00:00Z&to=2025-03-12T19:00:00Z&grain=day&tagKey=e_import',
    );
    expect(r.body.series[0]).toMatchObject({
      incomerKwh: 14.4,
      childrenKwh: 8.64,
      residualKwh: 5.76,
      residualPct: 40,
      byChild: [8.64, null],
      quality: 'partial',
    });
  });

  it('F-10: a meter with data for half of the period is missing with its share, and the loss figure is a dash (answers 18, 19, 134)', async () => {
    // two Karachi days; the counters stop at 2025-03-12T19:00Z, so the second day has no data at all
    const r = await get(
      '/nodes/plant/energy-balance?from=2025-03-10T19:00:00Z&to=2025-03-12T19:00:00Z&grain=day&tagKey=e_import',
    );
    // only the meter that never had data is missing (the one with the full period is not)
    expect(r.body.coverage.missing.map((m: { id: string }) => m.id)).toEqual(['mtr-10']);
    const half = await get(
      '/nodes/plant/energy-balance?from=2025-03-10T19:00:00Z&to=2025-03-14T19:00:00Z&grain=day&tagKey=e_import',
    );
    const byId = Object.fromEntries(
      half.body.coverage.missing.map((m: { id: string }) => [m.id, m]),
    );
    expect(Object.keys(byId).sort()).toEqual(['b-f1', 'b-inc', 'mtr-10']);
    for (const id of ['b-inc', 'b-f1']) {
      expect(byId[id].pct).toBeCloseTo(0.5, 2); // 2 of 4 days
      expect(byId[id].reason).toBe('communication_lost'); // offline now: a live state
    }
    expect(half.body.summary.residualKwh).toBeNull();
    expect(half.body.summary.incomerKwh).toBeGreaterThan(0);
    const nodes = await get(
      '/energy/nodes?from=2025-03-10T19:00:00Z&to=2025-03-14T19:00:00Z&grain=day&tagKey=e_import',
    );
    expect(
      nodes.body.devices.find((d: { deviceId: string }) => d.deviceId === 'b-inc').coverage,
    ).toBeCloseTo(0.5, 2);
    expect(
      nodes.body.nodes.find((n: { nodeId: string }) => n.nodeId === 'plant').unmeteredTotal,
    ).toBeNull();
  });

  it('GET /energy/nodes agrees with the balance: Total is a reference, residual equal', async () => {
    const r = await get(`/energy/nodes?${DAY1}&tagKey=e_import`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ siteId: 's1', unit: 'kWh', tagKey: 'e_import' });
    const node = (id: string) => r.body.nodes.find((x: { nodeId: string }) => x.nodeId === id);
    expect(node('plant')).toMatchObject({
      basis: 'total_meter',
      total: 14.4, // the Total meter, not 14.4 + its feeders
      childrenTotal: 8.64, // the retired f2 is not counted
      // 'lonely' (mtr-10) has no data: the remainder (5.76) is a dash and the note names the meter (B-2)
      unmeteredTotal: null,
      unmeteredPct: null,
    });
    expect(node('plant').coverage).toMatchObject({ expected: 1, withData: 1, missing: [] });
    expect(node('plant').unmeteredCoverage).toMatchObject({ expected: 3, withData: 2 });
    expect(node('plant').unmeteredCoverage.missing[0]).toMatchObject({ name: 'Name lonely-m' });
    expect(node('feed-1')).toMatchObject({ basis: 'children_sum', total: 8.64 });
    const dev = (id: string) => r.body.devices.find((x: { deviceId: string }) => x.deviceId === id);
    expect(dev('b-inc')).toMatchObject({ total: 14.4, unit: 'Wh' });
    expect(dev('b-inc').series[0]).toMatchObject({ energyKwh: 14.4, complete: true });
    const bal = await get(`/nodes/plant/energy-balance?${DAY1}&tagKey=e_import`);
    expect(node('plant').unmeteredTotal).toBe(bal.body.summary.residualKwh); // both a dash

    const only = await get(`/energy/nodes?${DAY1}&tagKey=e_import&deviceId=b-f1`);
    expect(only.body.nodes).toEqual([]);
    expect(only.body.devices.map((d: { deviceId: string }) => d.deviceId)).toEqual(['b-f1']);
    expect((await get(`/energy/nodes?${DAY1}&deviceId=zzz`)).status).toBe(404);
    expect((await get('/energy/nodes?grain=day')).status).toBe(400);
  });

  it('validates input', async () => {
    expect((await get(`/nodes/nope/energy-balance?${DAY1}`)).status).toBe(404);
    expect((await get(`/nodes/f1-meter/energy-balance?${DAY1}`)).status).toBe(400);
    expect((await get(`/nodes/plant/energy-balance?grain=day`)).status).toBe(400);
    expect((await get(`/nodes/bad%20id/energy-balance?${DAY1}`)).status).toBe(400);
    expect((await get(`/nodes/lonely-m/energy-balance?${DAY1}`)).status).toBe(400);
  });
});
