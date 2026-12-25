import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';
import { setRates, type Send } from './tariff-save';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/**
 * Golden numbers for plan item C-4 / owner decision OD-05: a retired meter counts in totals only for time before its
 * retirement date; a retired meter with no known date is never counted. Ten days (2025-03-10 .. 2025-03-20 UTC) of
 * a counter at 60 kWh per hour (1000 Wh per minute) on every meter; the retired meter is retired at the start of
 * day 6 (2025-03-15T00:00Z), so five of its ten days count.
 */
const RETIRED_AT = '2025-03-15T00:00:00Z';
const DAY_KWH = 60 * 24;
const DAY = 'grain=day';
const W = (from: string, to: string) => `from=${from}&to=${to}&${DAY}`;
const ALL = W('2025-03-10T00:00:00Z', '2025-03-20T00:00:00Z');
const BEFORE = W('2025-03-10T00:00:00Z', '2025-03-14T00:00:00Z');
const AFTER = W('2025-03-16T00:00:00Z', '2025-03-20T00:00:00Z');

const node = (
  id: string,
  parentId: string | null,
  kind: string,
  extra: Record<string, unknown> = {},
) => ({ id, parentId, kind, name: `Name ${id}`, ...extra });

describe('retired meters count until their retirement date (C-4, OD-05) e2e', () => {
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
           ('g-live', 's1', 'Live', 'generic', 70, 'tcp1', true),
           ('g-ret', 's1', 'Retired with date', 'generic', 71, 'tcp1', false),
           ('g-nodate', 's1', 'Retired no date', 'generic', 72, 'tcp1', false),
           ('g-tot', 's1', 'Area total', 'generic', 73, 'tcp1', true),
           ('g-ret2', 's1', 'Retired under a total', 'generic', 74, 'tcp1', false)`,
      );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter)
         SELECT d, k, u, true FROM unnest(ARRAY['g-live','g-ret','g-nodate','g-tot','g-ret2']) d,
           (VALUES ('e_act_del', 'Wh')) AS t(k, u)`,
      );
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter)
         SELECT 'g-ret', 'p_total', 'W', false`,
      );
      // 1000 Wh per minute (60 kWh per hour); g-tot at double that. One reading per minute, 10 days + 1 closing reading.
      const feed = (dev: string, whPerMin: number) =>
        c.query(
          `INSERT INTO counter_reading (time, tag_id, value, quality)
           SELECT TIMESTAMPTZ '2025-03-10T00:00:00Z' + i * INTERVAL '1 minute', t.id, 1000 + $2::int * i, 0
             FROM generate_series(0, 14400) AS i
             CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = $1 AND key = 'e_act_del') t`,
          [dev, whPerMin],
        );
      for (const d of ['g-live', 'g-ret', 'g-nodate', 'g-ret2']) await feed(d, 1000);
      await feed('g-tot', 2000);
      // analog minute rows of the retired meter for the day before its retirement date only (2025-03-14)
      await c.query(
        `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
         SELECT TIMESTAMPTZ '2025-03-14T00:00:00Z' + i * INTERVAL '1 minute', t.id, 100, 99, 101, 6, 6, 0
           FROM generate_series(0, 1439) AS i
           CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'g-ret' AND key = 'p_total') t`,
      );
      await c.query(
        `SELECT ems_compute_energy('2025-03-09T00:00:00Z'::timestamptz, '2025-03-21T00:00:00Z'::timestamptz)`,
      );
      for (const cagg of ['energy_1h', 'energy_1d']) {
        await c.query(
          `CALL refresh_continuous_aggregate('${cagg}', '2025-03-01T00:00:00Z'::timestamptz, '2025-03-25T00:00:00Z'::timestamptz)`,
        );
      }
      // g-ret is retired on 2025-03-15 (a row of app.device_retirement); g-ret2 too; g-nodate has no row.
      await c.query(
        `INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('g-ret', $1), ('g-ret2', $1)`,
        [RETIRED_AT],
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
          node('n-live', 'plant', 'meter', { deviceId: 'g-live' }),
          node('n-ret', 'plant', 'meter', { deviceId: 'g-ret' }),
          node('n-nodate', 'plant', 'meter', { deviceId: 'g-nodate' }),
          node('area1', 'plant', 'area'),
          node('n-tot', 'area1', 'meter', { deviceId: 'g-tot', isTotal: true }),
          node('n-ret2', 'area1', 'meter', { deviceId: 'g-ret2' }),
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
  const get = async (url: string, status = 200): Promise<{ status: number; body: any }> => {
    const res = await app.inject({ method: 'GET', url: `/api/v1${url}` });
    // a wrong route or a refused query must not pass as an answer
    expect({ url, status: res.statusCode }).toEqual({ url, status });
    return { status: res.statusCode, body: res.json() };
  };
  const nodeTotals = async (win: string): Promise<Record<string, number | null>> => {
    const r = await get(`/energy/nodes?tagKey=e_act_del&${win}`);
    expect(r.status).toBe(200);
    return Object.fromEntries(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      r.body.nodes.map((n: any) => [n.nodeId, n.total]),
    );
  };

  it('a 10-day report counts 5 days of the meter retired at day 6', async () => {
    const t = await nodeTotals(ALL);
    expect(t['n-live']).toBe(10 * DAY_KWH);
    expect(t['n-ret']).toBe(5 * DAY_KWH);
    // area1 is its own Total (g-tot, 2 x 60 kWh/h): the retired meter below it is never added to it
    expect(t['area1']).toBe(10 * 2 * DAY_KWH);
    // plant = live + retired-with-date (5 days) + area1; the retired meter without a date adds nothing
    expect(t['plant']).toBe(10 * DAY_KWH + 5 * DAY_KWH + 10 * 2 * DAY_KWH);
  });

  it('retired in the middle of a month: the month keeps the energy up to that moment, nothing after', async () => {
    const r = await get(
      '/energy/nodes?tagKey=e_act_del&grain=month&from=2025-03-01T00:00:00Z&to=2025-04-01T00:00:00Z',
    );
    expect(r.status).toBe(200);
    const meter = r.body.nodes.find((n: { nodeId: string }) => n.nodeId === 'n-ret');
    expect(meter.total).toBe(5 * DAY_KWH);
  });

  it('a report entirely before the retirement counts the meter fully', async () => {
    const t = await nodeTotals(BEFORE);
    expect(t['n-ret']).toBe(4 * DAY_KWH);
    expect(t['plant']).toBe(4 * DAY_KWH + 4 * DAY_KWH + 4 * 2 * DAY_KWH);
  });

  it('a report entirely after the retirement does not count the meter', async () => {
    const t = await nodeTotals(AFTER);
    expect(t['plant']).toBe(4 * DAY_KWH + 4 * 2 * DAY_KWH);
  });

  it('a retired meter with no known date is never counted, in any window', async () => {
    // g-nodate has the same 60 kWh/h data as the others, yet no plant total contains it
    const live = (days: number) => days * DAY_KWH;
    expect((await nodeTotals(ALL))['plant']).toBe(live(10) + live(5) + live(20));
    expect((await nodeTotals(BEFORE))['plant']).toBe(live(4) + live(4) + live(8));
    expect((await nodeTotals(AFTER))['plant']).toBe(live(4) + live(8));
  });

  it('a window that starts exactly at the retirement date does not count the meter (half-open)', async () => {
    const t = await nodeTotals(W(RETIRED_AT, '2025-03-18T00:00:00Z'));
    // live 3 days + area1 Total 3 days at double rate; the meter retired at the window start adds nothing
    expect(t['plant']).toBe(3 * DAY_KWH + 3 * 2 * DAY_KWH);
  });

  it('the ancestor and its descendant are never both summed: the retired meter under a Total adds nothing', async () => {
    const t = await nodeTotals(ALL);
    expect(t['area1']).toBe(10 * 2 * DAY_KWH);
    const b = await get(`/nodes/area1/energy-balance?${ALL}&tagKey=e_act_del`);
    expect(b.status).toBe(200);
    // the retired child counts for its first 5 days in the balance of area1 (a child, not added to the Total)
    const kids = b.body.children.map((k: { nodeId: string }) => k.nodeId);
    expect(kids).toContain('n-ret2');
    expect(b.body.incomer.deviceIds).toEqual(['g-tot']);
  });

  describe("the pieces of a period add up to the whole, also in the retired meter's own view", () => {
    // g-ret (node n-ret) is retired at 2025-03-15T00:00Z. BEFORE + RDAY + AFTER = ALL.
    const P = {
      before: ['2025-03-10T00:00:00Z', '2025-03-15T00:00:00Z'],
      rday: ['2025-03-15T00:00:00Z', '2025-03-16T00:00:00Z'],
      after: ['2025-03-16T00:00:00Z', '2025-03-20T00:00:00Z'],
      all: ['2025-03-10T00:00:00Z', '2025-03-20T00:00:00Z'],
    } as const;
    const win = ([f, t]: readonly [string, string] | readonly string[]) => W(f!, t!);

    it('the meter node: before = 5 days, the day of the date and after = nothing, whole = 5 days', async () => {
      const own = async (k: keyof typeof P) => (await nodeTotals(win(P[k])))['n-ret'];
      expect(await own('before')).toBe(5 * DAY_KWH);
      expect(await own('rday')).toBeNull();
      expect(await own('after')).toBeNull();
      expect(await own('all')).toBe(5 * DAY_KWH);
      let sum = 0;
      for (const k of ['before', 'rday', 'after'] as const) sum += (await own(k)) ?? 0;
      expect(sum).toBe(await own('all'));
    });

    it('cost of the meter node: the energy of the pieces adds up to the whole', async () => {
      const send: Send = async (method, url, body) => {
        const res = await app.inject({
          method,
          url: `/api/v1${url}`,
          headers: body === undefined ? {} : { 'content-type': 'application/json' },
          ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
        });
        return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
      };
      await setRates(send, {
        schemaVersion: 1,
        currency: 'PKR',
        peakWindows: [{ startHour: 18, endHour: 22 }],
        peakRatePerKwh: 41,
        offPeakRatePerKwh: 32,
        mdiRatePerKw: 1250,
        fixedChargePerMonth: 150000,
      });
      const kwh = async (k: keyof typeof P) => {
        const [f, to] = P[k];
        const r = await get(`/cost?from=${f}&to=${to}&nodeIds=n-ret`);
        expect(r.status).toBe(200);
        return (r.body.peakKwh ?? 0) + (r.body.offpeakKwh ?? 0);
      };
      const before = await kwh('before');
      const rday = await kwh('rday');
      const after = await kwh('after');
      const all = await kwh('all');
      expect(before).toBeCloseTo(5 * DAY_KWH, 1);
      expect(rday).toBe(0);
      expect(after).toBe(0);
      expect(before + rday + after).toBeCloseTo(all, 1);
    });

    it('an Energy Usage report with the meter as source: the pieces add up to the whole', async () => {
      const total = async (k: keyof typeof P) => {
        const [from, to] = P[k];
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/reports/preview',
          headers: { 'content-type': 'application/json' },
          payload: JSON.stringify({
            template: 'energy_usage',
            includeQuality: true,
            sources: [{ kind: 'device', id: 'g-ret' }],
            period: 'custom',
            from,
            to,
            rollup: 'day',
          }),
        });
        expect(res.statusCode).toBe(200);
        const doc = res.json() as {
          notes: string[];
          table: { totalRow?: [string, number] };
        };
        return { kwh: doc.table.totalRow?.[1] ?? 0, notes: doc.notes };
      };
      const b = await total('before');
      const r = await total('rday');
      const a = await total('after');
      const all = await total('all');
      expect(b.kwh).toBe(5 * DAY_KWH);
      expect(r.kwh).toBe(0);
      expect(a.kwh).toBe(0);
      expect(b.kwh + r.kwh + a.kwh).toBe(all.kwh);
      // the periods after the date are not called missing or partial
      expect(a.notes.join(' ')).not.toMatch(/with no data|partly reported/);
    });

    it('a retired meter with NO date keeps the old own-history view (not cut)', async () => {
      const t = await nodeTotals(win(P.after));
      expect(t['n-nodate']).toBe(4 * DAY_KWH);
    });
  });

  it('balance of the site: the retired meter is a child only while it counts', async () => {
    const before = await get(`/nodes/plant/energy-balance?${BEFORE}&tagKey=e_act_del`);
    const after = await get(`/nodes/plant/energy-balance?${AFTER}&tagKey=e_act_del`);
    const ids = (r: { body: { children: { nodeId: string }[] } }) =>
      r.body.children.map((k) => k.nodeId);
    expect(ids(before)).toContain('n-ret');
    expect(ids(after)).not.toContain('n-ret');
    expect(ids(before)).not.toContain('n-nodate');
    expect(ids(after)).not.toContain('n-nodate');
  });

  it('an energy-usage report counts the retired meter only before its date', async () => {
    const preview = async (from: string, to: string) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/reports/preview',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({
          template: 'energy_usage',
          sources: [],
          period: 'custom',
          from,
          to,
          rollup: 'day',
        }),
      });
      return { status: res.statusCode, text: res.body };
    };
    const all = await preview('2025-03-10T00:00:00Z', '2025-03-20T00:00:00Z');
    expect(all.status).toBe(200);
    // total kWh of the site: live 14400 + retired-with-date 7200 + area1 Total 28800 = 50400
    expect(all.text).toMatch(/50[, ]?400/);
    const after = await preview('2025-03-16T00:00:00Z', '2025-03-20T00:00:00Z');
    // 4 days: live 5760 + area1 11520 = 17280 (the retired meter adds nothing)
    expect(after.text).toMatch(/17[, ]?280/);
  });

  it('data health judges a retired meter only before its date', async () => {
    const r = await get('/data-health?from=2025-03-14T00:00:00Z&to=2025-03-16T00:00:00Z');
    expect(r.status).toBe(200);
    const dev = r.body.devices.find((d: { id: string }) => d.id === 'g-ret');
    // 1 analog tag; the 1440 minutes before the date are all good, so 100 % (judged over the whole two days it
    // would be 50 %)
    expect(dev).toMatchObject({ id: 'g-ret', pct: 100, lastGood: '2025-03-14T23:59:00.000Z' });
    const after = await get('/data-health?from=2025-03-16T00:00:00Z&to=2025-03-17T00:00:00Z');
    expect(after.body.devices.find((d: { id: string }) => d.id === 'g-ret')).toBeUndefined();
  });

  it('the device list and the hierarchy show the retirement date', async () => {
    const devices = await get('/devices');
    const ret = devices.body.find((d: { id: string }) => d.id === 'g-ret');
    expect(ret).toMatchObject({ enabled: false, retired_at: '2025-03-15T00:00:00.000Z' });
    expect(devices.body.find((d: { id: string }) => d.id === 'g-nodate').retired_at).toBeNull();
    expect(devices.body.find((d: { id: string }) => d.id === 'g-live')).not.toHaveProperty(
      'retired_at',
    );
    const h = await get('/hierarchy');
    expect(h.body.retired.find((d: { id: string }) => d.id === 'g-ret').retiredAt).toBe(
      '2025-03-15T00:00:00.000Z',
    );
    expect(h.body.retired.find((d: { id: string }) => d.id === 'g-nodate').retiredAt).toBeNull();
  });

  describe('PUT /devices/:id/retirement', () => {
    const put = async (id: string, body: unknown) => {
      const res = await app.inject({
        method: 'PUT',
        url: `/api/v1/devices/${id}/retirement`,
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify(body),
      });
      return { status: res.statusCode, body: res.json() };
    };

    it('sets, changes and clears the date of a retired meter, and the totals follow', async () => {
      const set = await put('g-nodate', { retiredAt: '2025-03-12T00:00:00Z' });
      expect(set).toMatchObject({
        status: 200,
        body: { deviceId: 'g-nodate', retiredAt: '2025-03-12T00:00:00.000Z' },
      });
      expect((await nodeTotals(ALL))['plant']).toBe(37 * DAY_KWH);
      expect((await put('g-nodate', { retiredAt: null })).status).toBe(200);
      expect((await nodeTotals(ALL))['plant']).toBe(35 * DAY_KWH);
    });

    it('data health is not served from its cache after the date is changed', async () => {
      const url = '/data-health?from=2025-03-14T00:00:00Z&to=2025-03-16T00:00:00Z';
      const has = async () =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (await get(url)).body.devices.some((d: any) => d.id === 'g-ret');
      expect(await has()).toBe(true); // cached for a minute
      expect((await put('g-ret', { retiredAt: null })).status).toBe(200);
      expect(await has()).toBe(false); // a retired meter with no date is not judged
      expect((await put('g-ret', { retiredAt: RETIRED_AT })).status).toBe(200);
      expect(await has()).toBe(true);
    });

    it('a meter switched on at the same moment is never given a stale date (two connections)', async () => {
      const a = new Client({ connectionString: fixture.dsn });
      const admin = new Client({ connectionString: fixture.dsn });
      await admin.connect();
      await admin.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ('g-race', 's1', 'Race', 'generic', 90, 'tcp1', false)`,
      );
      await a.connect();
      try {
        // connection A switches the meter on and keeps the transaction open (the collector sync does this)
        await a.query('BEGIN');
        await a.query(`UPDATE device SET enabled = true WHERE id = 'g-race'`);
        // connection B (the API) tries to give it a date: it must wait for A, look again and refuse
        let settled = false;
        const pending = put('g-race', { retiredAt: '2025-03-12T00:00:00Z' }).then((r) => {
          settled = true;
          return r;
        });
        await new Promise((r) => setTimeout(r, 700));
        expect(settled).toBe(false); // still waiting on the row lock
        await a.query('COMMIT');
        expect((await pending).status).toBe(409);
        const rows = await admin.query(
          `SELECT 1 FROM app.device_retirement WHERE device_id = 'g-race'`,
        );
        expect(rows.rowCount).toBe(0);
      } finally {
        await a.end();
        await admin.end();
      }
    });

    it('refuses a live meter (409), an unknown meter (404) and a bad body (400)', async () => {
      expect((await put('g-live', { retiredAt: '2025-03-12T00:00:00Z' })).status).toBe(409);
      expect((await put('nope', { retiredAt: '2025-03-12T00:00:00Z' })).status).toBe(404);
      expect((await put('g-ret', { retiredAt: 'yesterday' })).status).toBe(400);
      expect((await put('g-ret', {})).status).toBe(400);
    });

    it('refuses a date in the future (400) and writes nothing (answer 87)', async () => {
      const before = (await get('/hierarchy')).body.retired;
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
      expect((await put('g-ret', { retiredAt: tomorrow })).status).toBe(400);
      expect((await get('/hierarchy')).body.retired).toEqual(before);
    });

    it('suggests the last good reading, read from history, then from the stored value', async () => {
      const at = async (id: string) => (await get(`/devices/${id}/retirement`)).body.lastGoodAt;
      // g-ret still sends its counter after its date: the newest good counter minute is later than the analog one
      expect(await at('g-ret')).toBe('2025-03-20T00:00:00.000Z');
      expect((await get('/devices/nope/retirement', 404)).status).toBe(404);
      const c = new Client({ connectionString: fixture.dsn });
      await c.connect();
      try {
        // g-sug: its counter stops at noon on the 14th, its analog values run to 23:59
        await c.query(
          `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
           VALUES ('g-sug', 's1', 'Suggest', 'generic', 92, 'tcp1', false)`,
        );
        await c.query(
          `INSERT INTO tag (device_id, key, unit, is_counter)
           VALUES ('g-sug', 'e_act_del', 'Wh', true), ('g-sug', 'p_total', 'W', false)`,
        );
        await c.query(
          `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
           SELECT TIMESTAMPTZ '2025-03-14T23:59:00Z', id, 100, 99, 101, 6, 6, 0
             FROM tag WHERE device_id = 'g-sug' AND key = 'p_total'`,
        );
        await c.query(
          `INSERT INTO counter_reading (time, tag_id, value, quality)
           SELECT TIMESTAMPTZ '2025-03-14T12:00:00Z', id, 1000, 0
             FROM tag WHERE device_id = 'g-sug' AND key = 'e_act_del'`,
        );
        expect(await at('g-sug')).toBe('2025-03-14T23:59:00.000Z'); // no stored row: the history search
        // none of these is a good reading of the meter: all analog values bad, a time not yet come,
        // an analog row on the counter tag, a counter reading of bad quality, without a value, or not yet come
        await c.query(
          `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
           SELECT b, t.id, v.x, v.x, v.x, g, 6, 0
             FROM (VALUES (TIMESTAMPTZ '2025-03-16T00:00:00Z', 'p_total', 0, NULL::float8),
                          (date_trunc('minute', now()) + INTERVAL '2 hours', 'p_total', 6, 1),
                          (TIMESTAMPTZ '2025-03-16T00:01:00Z', 'e_act_del', 6, 1)) AS r(b, k, g, av)
             CROSS JOIN LATERAL (SELECT r.av AS x) v
             JOIN tag t ON t.device_id = 'g-sug' AND t.key = r.k`,
        );
        await c.query(
          `INSERT INTO counter_reading (time, tag_id, value, quality)
           SELECT r.t, t.id, r.v, r.q
             FROM (VALUES (TIMESTAMPTZ '2025-03-16T00:00:00Z', 2000::numeric, 3),
                          (TIMESTAMPTZ '2025-03-16T00:01:00Z', NULL::numeric, 0),
                          (date_trunc('minute', now()) + INTERVAL '2 hours', 3000::numeric, 0)) AS r(t, v, q)
             JOIN tag t ON t.device_id = 'g-sug' AND t.key = 'e_act_del'`,
        );
        expect(await at('g-sug')).toBe('2025-03-14T23:59:00.000Z');
        // the stored value of migration 0026 (F-17) takes the place of the analog search
        await c.query(`INSERT INTO device_last_good VALUES ('g-sug', '2025-03-14T13:00:00Z')`);
        expect(await at('g-sug')).toBe('2025-03-14T13:00:00.000Z');
        // and a later counter reading still wins over it, rounded down to the minute
        await c.query(
          `INSERT INTO counter_reading (time, tag_id, value, quality)
           SELECT TIMESTAMPTZ '2025-03-14T13:01:42Z', id, 1100, 0
             FROM tag WHERE device_id = 'g-sug' AND key = 'e_act_del'`,
        );
        expect(await at('g-sug')).toBe('2025-03-14T13:01:00.000Z');
      } finally {
        await c.end();
      }
    });

    it('refuses a date only a few minutes ahead as well', async () => {
      const soon = new Date(Date.now() + 5 * 60_000).toISOString();
      expect((await put('g-nodate', { retiredAt: soon })).status).toBe(400);
    });

    it('writes an audit row', async () => {
      const c = new Client({ connectionString: fixture.dsn });
      await c.connect();
      try {
        const r = await c.query(
          `SELECT action, target_id, detail FROM app.audit_event WHERE action = 'device_retirement_update' ORDER BY id`,
        );
        expect(r.rows.length).toBeGreaterThanOrEqual(2);
        expect(r.rows[0]).toMatchObject({
          target_id: 'g-nodate',
          detail: { retiredAt: '2025-03-12T00:00:00.000Z', previousRetiredAt: null },
        });
        expect(r.rows[1].detail).toEqual({
          retiredAt: null,
          previousRetiredAt: '2025-03-12T00:00:00.000Z',
        });
      } finally {
        await c.end();
      }
    });
  });

  it('off and on again keeps the record; totals are those of a live meter, as before (answer 93)', async () => {
    const url = `/energy/nodes?tagKey=e_act_del&${ALL}`;
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    const sql = (q: string) => c.query(q);
    const history = async () =>
      (
        await sql(
          `SELECT retired_at FROM app.device_retirement_history WHERE device_id = 'g-ret' ORDER BY id`,
        )
      ).rows.map((r) => (r.retired_at as Date).toISOString());
    try {
      // while retired the meter has five of its ten days
      expect((await nodeTotals(ALL))['n-ret']).toBe(5 * DAY_KWH);
      await sql(`UPDATE device SET enabled = true WHERE id = 'g-ret'`);
      const live = (await get(url)).body;
      expect((await nodeTotals(ALL))['n-ret']).toBe(10 * DAY_KWH);
      expect((await nodeTotals(ALL))['n-live']).toBe(10 * DAY_KWH);
      // the kept record changes nothing: the same answer with the record taken away
      await sql(`CREATE TEMP TABLE keep AS SELECT * FROM app.device_retirement_history`);
      await sql(`DELETE FROM app.device_retirement_history`);
      expect((await get(url)).body).toEqual(live);
      await sql(`INSERT INTO app.device_retirement_history SELECT * FROM keep`);
      expect((await get(url)).body).toEqual(live);
      const first = await history();
      expect(first.length).toBeGreaterThan(0);
      // retired a second time, with another date, then back on: both records stay
      await sql(`UPDATE device SET enabled = false WHERE id = 'g-ret'`);
      await sql(`SELECT * FROM app.device_retirement_set('g-ret', '2025-03-17T00:00:00Z', 'u1')`);
      await sql(`UPDATE device SET enabled = true WHERE id = 'g-ret'`);
      expect(await history()).toEqual([...first, '2025-03-17T00:00:00.000Z']);
      expect((await get(url)).body).toEqual(live);
    } finally {
      await c.end();
    }
  });

  it('lists a retired meter that is not placed in the tree (answer 88)', async () => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ('g-loose', 's1', 'Loose', 'generic', 91, 'tcp1', false)`,
      );
    } finally {
      await c.end();
    }
    const h = (await get('/hierarchy')).body;
    expect(h.retiredUnplaced).toContainEqual({
      id: 'g-loose',
      name: 'Loose',
      enabled: false,
      retiredAt: null,
    });
    expect(h.retiredUnplaced.map((d: { id: string }) => d.id)).not.toContain('g-nodate');
    expect(h.unassigned.map((d: { id: string }) => d.id)).not.toContain('g-loose');
  });

  it('turning a meter back on clears its date (so a later retirement starts without one)', async () => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(`UPDATE device SET enabled = true WHERE id = 'g-ret2'`);
      const live = await c.query(`SELECT 1 FROM app.device_retirement WHERE device_id = 'g-ret2'`);
      expect(live.rowCount).toBe(0);
      await c.query(`UPDATE device SET enabled = false WHERE id = 'g-ret2'`);
      const again = await c.query(`SELECT 1 FROM app.device_retirement WHERE device_id = 'g-ret2'`);
      expect(again.rowCount).toBe(0);
    } finally {
      await c.end();
    }
    const dev = (await get('/devices')).body.find((d: { id: string }) => d.id === 'g-ret2');
    expect(dev).toMatchObject({ enabled: false, retired_at: null });
  });
});
