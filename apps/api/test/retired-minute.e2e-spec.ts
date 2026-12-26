import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { DbService } from '../src/db/db.service';
import { PgHistoryRepository } from '../src/history/pg-history.repository';
import { Fixture, createFixture } from './db-fixture';
import { setRates, type Send } from './tariff-save';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/**
 * F-11 (R3-1): a meter retired at 10:30 counts to 10:30 (owner answers 79, 80, 89, 91). Every meter reads 1 kWh a
 * minute (60 kW) from 04:00 to 14:00 UTC on 2025-03-10, so a figure in kWh is a number of minutes.
 */
describe('retired meter counted to the minute (F-11, R3-1) e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let db: DbService;
  let repo: PgHistoryRepository;
  const DAY = '2025-03-10';
  const z = (hhmm: string) => new Date(`${DAY}T${hhmm}:00Z`);

  const sql = async (text: string, params: unknown[] = []) => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      return (await c.query(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  let unit = 60;
  const addMeter = async (id: string) => {
    await sql(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ($1, 's1', $1, 'generic', $2, 'tcp1', true)`,
      [id, unit++],
    );
    const [t] = await sql(
      `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ($1, 'e_act_del', 'Wh', true) RETURNING id`,
      [id],
    );
    return (t as { id: number }).id;
  };
  /** One reading a minute, 1 kWh apart, from `from` for `minutes` minutes. */
  const run = (id: number, from: Date, minutes: number, start = 0) =>
    sql(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT $2::timestamptz + i * INTERVAL '1 minute', $1, $3::bigint + 1000 * i, 0
         FROM generate_series(0, $4::int) AS i`,
      [id, from.toISOString(), start, minutes],
    );
  const refresh = async () => {
    for (const cagg of ['energy_1h', 'energy_1d'])
      await sql(
        `CALL refresh_continuous_aggregate('${cagg}', '2025-02-01T00:00:00Z'::timestamptz, '2025-04-15T00:00:00Z'::timestamptz)`,
      );
  };
  const compute = async (where = 'true') => {
    await sql(
      `SELECT ems_compute_energy_tag(id, '2025-03-01T00:00:00Z'::timestamptz, '2025-03-25T00:00:00Z'::timestamptz)
         FROM tag WHERE ${where}`,
    );
    await refresh();
  };
  const retire = async (id: string, at: Date) => {
    await sql(`UPDATE device SET enabled = false WHERE id = $1`, [id]);
    await sql(`DELETE FROM app.device_retirement WHERE device_id = $1`, [id]);
    await sql(`INSERT INTO app.device_retirement (device_id, retired_at) VALUES ($1, $2)`, [
      id,
      at.toISOString(),
    ]);
  };
  const kwh = async (id: number, grain: 'hour' | 'day' | 'month' = 'hour') =>
    (await repo.energy([id], z('04:00'), z('14:00'), grain)).map((r) => ({
      ts: r.ts.toISOString().slice(11, 16),
      kwh: r.energy === null ? null : Number(r.energy) / 1000,
      minutes: Number(r.minutes),
      expected: Number(r.expected_minutes),
      complete: r.complete,
    }));
  const total = async (id: number, grain: 'hour' | 'day' | 'month' = 'hour') =>
    (await kwh(id, grain)).reduce((a, r) => a + (r.kwh ?? 0), 0);

  let cutId: number;
  let liveId: number;
  let gapId: number;
  let zeroId: number;
  let oldId: number;
  let longId: number;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    await sql(
      `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    cutId = await addMeter('m-cut');
    liveId = await addMeter('m-live');
    await run(cutId, z('04:00'), 600);
    await run(liveId, z('04:00'), 600);
    // silent from 10:00 to 11:00 while the counter goes on: a gap, spread over its minutes
    gapId = await addMeter('m-gap');
    await run(gapId, z('04:00'), 360);
    await run(gapId, z('11:00'), 180, 420_000);
    // silent from 10:00 to 11:00 and the counter does not move: a measured zero, one stored row
    zeroId = await addMeter('m-zero');
    await run(zeroId, z('04:00'), 360);
    await run(zeroId, z('11:00'), 180, 360_000);
    // silent from 09:49 to 10:50, stored as one row as before 0021 (not spread): 61 kWh over 61 minutes
    oldId = await addMeter('m-old');
    await run(oldId, z('04:00'), 349);
    await run(oldId, z('10:50'), 190, 410_000);
    // 500 kWh over a gap of 10 days that begins at 05:00
    longId = await addMeter('m-long');
    await run(longId, z('04:00'), 60);
    await run(longId, new Date('2025-03-20T05:00:00Z'), 1, 560_000);
    await sql(
      `UPDATE ems_gap_spread_setting SET effective_from = '2000-01-01+00', enabled = false`,
    );
    await compute(`device_id = 'm-old'`);
    await sql(`UPDATE ems_gap_spread_setting SET enabled = true`);
    await compute(`device_id <> 'm-old'`);
    db = new DbService({ databaseUrl: fixture.dsn } as never);
    repo = new PgHistoryRepository(db);
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 300_000);

  afterAll(async () => {
    await app?.close();
    await db?.onModuleDestroy();
    await fixture?.drop();
  });

  it.each([
    ['10:00', 360],
    ['10:01', 361],
    ['10:30', 390],
    ['10:59', 419],
    ['11:00', 420],
  ])('cut at %s: %d minutes from 04:00, the same by hour, day and month', async (at, minutes) => {
    await retire('m-cut', z(at));
    for (const grain of ['hour', 'day', 'month'] as const) {
      expect(await total(cutId, grain)).toBe(minutes);
      expect((await kwh(cutId, grain)).every((r) => r.complete && r.minutes === r.expected)).toBe(
        true,
      );
    }
    const hours = await repo.dataHours([cutId], z('04:00'), z('14:00'));
    expect(hours.reduce((a, h) => a + h.minutes, 0)).toBe(minutes);
  });

  it('a date inside a minute keeps that minute; a date at the last reading keeps the last half hour', async () => {
    await retire('m-cut', new Date(`${DAY}T10:29:30Z`));
    expect(await total(cutId)).toBe(390);
    await retire('m-cut', z('14:00'));
    expect(await total(cutId)).toBe(600);
  });

  it('two meters with different dates in one hour, and one without a date', async () => {
    await retire('m-cut', z('10:15'));
    await retire('m-gap', z('10:45'));
    const rows = await repo.energy([cutId, gapId, liveId], z('10:00'), z('11:00'), 'hour');
    const by = new Map(rows.map((r) => [r.tag_id, Number(r.energy) / 1000]));
    expect([by.get(cutId), by.get(gapId), by.get(liveId)]).toEqual([15, 45, 60]);
  });

  it('a one-hour gap over the date is split at the date (answer 91)', async () => {
    await retire('m-gap', z('10:30'));
    expect((await kwh(gapId)).at(-1)).toMatchObject({ ts: '10:00', kwh: 30, minutes: 30 });
    expect(await total(gapId, 'day')).toBe(390);
  });

  it('a measured-zero stretch over the date counts its minutes up to the date', async () => {
    await retire('m-zero', z('10:30'));
    expect((await kwh(zeroId)).at(-1)).toMatchObject({
      ts: '10:00',
      kwh: 0,
      minutes: 30,
      expected: 30,
      complete: true,
    });
    expect((await kwh(zeroId, 'day'))[0]).toMatchObject({ kwh: 360, minutes: 390, expected: 390 });
  });

  it.each([
    ['10:00', 360],
    ['10:30', 390],
  ])('a gap kept as one row from 09:49 is split by time at %s', async (at, expected) => {
    await retire('m-old', z(at));
    for (const grain of ['hour', 'day', 'month'] as const)
      expect(await total(oldId, grain)).toBeCloseTo(expected, 6);
  });

  it('pins today: a gap over 7 days that ends after the date is dropped whole', async () => {
    await retire('m-long', new Date('2025-03-14T00:00:00Z'));
    const window = [z('00:00'), new Date('2025-03-22T00:00:00Z')] as const;
    expect(await repo.unallocated([longId], ...window)).toEqual([]);
    const rows = await repo.energy([longId], ...window, 'day');
    expect(rows.reduce((a, r) => a + Number(r.energy), 0)).toBe(60_000);
  });

  it('both edges are exact: a start and an end inside an hour', async () => {
    const between = async (id: number, start: string, end: string) =>
      (
        await repo.readSpans([{ id, start: z(start), end: z(end) }], z('04:00'), z('14:00'), 'hour')
      ).map((r) => [r.ts.toISOString().slice(11, 16), Number(r.energy) / 1000, r.complete]);
    expect(await between(liveId, '09:40', '11:10')).toEqual([
      ['09:00', 20, true],
      ['10:00', 60, true],
      ['11:00', 10, true],
    ]);
    // both inside one hour
    expect(await between(liveId, '10:10', '10:30')).toEqual([['10:00', 20, true]]);
    // a start inside a measured-zero stretch
    expect(await between(zeroId, '10:20', '12:00')).toEqual([
      ['10:00', 0, true],
      ['11:00', 60, true],
    ]);
    // a start inside the one-row gap: 30 kWh of it lie after 10:20, and 10 kWh were read from 10:50 to 11:00
    const old = await between(oldId, '10:20', '12:00');
    expect(old[0]![1]).toBeCloseTo(40, 6);
  });

  /** kWh of one meter that starts at `start`, over one period. */
  const since = async (id: number, start: string, from: string, to: string) =>
    (await repo.readSpans([{ id, start: z(start) }], z(from), z(to), 'hour')).reduce(
      (a, r) => a + Number(r.energy) / 1000,
      0,
    );

  it('a start on a whole hour splits a one-row gap too', async () => {
    // of the gap row, 50 kWh lie after 10:00, and 10 kWh were read from 10:50 to 11:00
    expect(await since(oldId, '10:00', '04:00', '11:00')).toBeCloseTo(60, 6);
  });

  it('periods in a row add up when a one-row gap reaches over their end', async () => {
    const whole = await since(oldId, '08:00', '04:00', '14:00');
    const first = await since(oldId, '08:00', '04:00', '10:00');
    const second = await since(oldId, '08:00', '10:00', '14:00');
    expect(first + second).toBeCloseTo(whole, 6);
  });

  it('periods split at the start itself add up over a one-row gap', async () => {
    const whole = await since(oldId, '10:00', '04:00', '14:00');
    const first = await since(oldId, '10:00', '04:00', '10:00');
    const second = await since(oldId, '10:00', '10:00', '14:00');
    expect(first).toBe(0);
    expect(second).toBeCloseTo(whole, 6);
  });

  it('a late reading inside the cut hour changes the figure as anywhere else', async () => {
    const id = await addMeter('m-late');
    await run(id, z('04:00'), 360);
    await run(id, z('10:20'), 100, 380_000);
    await compute(`id = ${id}`);
    await retire('m-late', z('10:30'));
    expect(await total(id)).toBe(390);
    // the counter still stood at 360 kWh at 10:19
    await sql(
      `INSERT INTO counter_reading (time, tag_id, value, quality) VALUES ($1, $2, 360000, 0)`,
      [z('10:19').toISOString(), id],
    );
    await compute(`id = ${id}`);
    expect(await total(id)).toBe(390);
    expect((await kwh(id)).at(-1)).toMatchObject({ kwh: 30, minutes: 30, complete: true });
  });

  it('a held and then rejected reading inside the cut hour', async () => {
    await sql(`UPDATE energy_guard_setting SET effective_from = '2025-01-01T00:00:00Z'`);
    const id = await addMeter('m-held');
    await run(id, z('04:00'), 600);
    await sql(`UPDATE counter_reading SET value = 3000000000000 WHERE tag_id = $1 AND time = $2`, [
      id,
      z('10:15').toISOString(),
    ]);
    await compute(`id = ${id}`);
    await retire('m-held', z('10:30'));
    // while the jump waits for a review its minute counts nothing
    expect(await total(id)).toBeLessThan(390);
    await sql(
      `SELECT ems_energy_review(tag_id, prev_time, 'reject', cur_time, 'installer', 'wrong reading')
         FROM energy_held WHERE tag_id = $1`,
      [id],
    );
    await sql(`CALL ems_late_data_job(0, '{}'::jsonb)`);
    await refresh();
    expect(await total(id)).toBeCloseTo(390, 6);
  });

  it('report, node totals, energy per meter and demand all stop at the same minute', async () => {
    await retire('m-cut', z('10:30'));
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: { 'if-match': '0', 'content-type': 'application/json' },
      payload: JSON.stringify({
        siteId: 's1',
        nodes: [
          { id: 'plant', parentId: null, kind: 'site', name: 'Plant' },
          { id: 'n-cut', parentId: 'plant', kind: 'meter', name: 'Cut', deviceId: 'm-cut' },
        ],
      }),
    });
    expect(put.statusCode).toBe(200);
    const window = `from=${z('10:00').toISOString()}&to=${z('11:00').toISOString()}`;
    const get = async (url: string) => {
      const res = await app.inject({ method: 'GET', url: `/api/v1${url}` });
      expect(res.statusCode).toBe(200);
      return res.json();
    };
    const nodes = await get(`/energy/nodes?tagKey=e_act_del&grain=hour&${window}`);
    expect(nodes.devices[0].total).toBe(30);
    const one = await get(`/energy?deviceId=m-cut&tagKey=e_act_del&grain=hour&${window}`);
    expect(Number(one.tags[0].series[0].energy)).toBe(30_000);
    const report = await app.inject({
      method: 'POST',
      url: '/api/v1/reports/preview',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        template: 'energy_usage',
        sources: [{ kind: 'device', id: 'm-cut' }],
        period: 'custom',
        from: z('10:00').toISOString(),
        to: z('11:00').toISOString(),
        rollup: 'hour',
      }),
    });
    expect(report.statusCode).toBe(200);
    expect(JSON.stringify(report.json().table.rows)).toContain('30');
    const demand = await get(
      `/demand?deviceId=m-cut&from=${z('04:00').toISOString()}&to=${z('14:00').toISOString()}`,
    );
    expect(demand.intervals).toMatchObject({ total: 13, measured: 13 });
    expect(demand.lastFinished).toMatchObject({ kw: 60, end: z('10:30').toISOString() });
  });

  it.each(['10:15', '10:30', '10:31', '14:00'])(
    'a period to %s with a date at 10:30 counts the cut hour up to the date and no further',
    async (to) => {
      await retire('m-cut', z('10:30'));
      for (const grain of ['hour', 'day'] as const) {
        const rows = await repo.energy([cutId], z('10:00'), z(to), grain);
        expect(rows.map((r) => Number(r.energy) / 1000)).toEqual([30]);
      }
      const hours = await repo.dataHours([cutId], z('10:00'), z(to));
      expect(hours.map((h) => h.minutes)).toEqual([to === '10:15' ? 15 : 30]);
    },
  );

  it('cost: a period that ends in or at the cut minute is not called incomplete', async () => {
    await retire('m-cut', z('10:30'));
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
      mdiRatePerKw: null,
      fixedChargePerMonth: null,
    });
    for (const to of ['10:30', '10:45']) {
      const res = await send(
        'GET',
        `/cost?nodeIds=n-cut&from=${z('04:00').toISOString()}&to=${z(to).toISOString()}`,
      );
      expect(res.status).toBe(200);
      const r = res.body as { offpeakKwh: number; peakKwh: number; warnings: string[] };
      expect(r.offpeakKwh + r.peakKwh).toBe(390);
      expect(r.warnings.join(' ')).not.toContain('incomplete');
    }
  });

  /** Silent from 09:49 to 10:50 and kept as one row, as `m-old` is (later tests compute that one again). */
  const oneRowGap = async (name: string) => {
    const id = await addMeter(name);
    await run(id, z('04:00'), 349);
    await run(id, z('10:50'), 190, 410_000);
    await sql(`UPDATE ems_gap_spread_setting SET enabled = false`);
    await compute(`id = ${id}`);
    await sql(`UPDATE ems_gap_spread_setting SET enabled = true`);
    await retire(name, z('10:30'));
    return id;
  };

  it('periods add up when a one-row gap reaches over their end and over the date', async () => {
    const id = await oneRowGap('m-row');
    const kwhIn = async (from: string, to: string) =>
      (await repo.energy([id], z(from), z(to), 'hour')).reduce(
        (a, r) => a + Number(r.energy) / 1000,
        0,
      );
    expect(await kwhIn('04:00', '14:00')).toBeCloseTo(390, 6);
    expect((await kwhIn('04:00', '10:00')) + (await kwhIn('10:00', '14:00'))).toBeCloseTo(390, 6);
  });

  it('cost: the same gap over the edge of a piece of 62 days', async () => {
    await oneRowGap('m-row-cost');
    const revision = (await app.inject({ method: 'GET', url: '/api/v1/hierarchy' })).json()
      .revision;
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: { 'if-match': String(revision), 'content-type': 'application/json' },
      payload: JSON.stringify({
        siteId: 's1',
        nodes: [
          { id: 'plant', parentId: null, kind: 'site', name: 'Plant' },
          { id: 'n-row', parentId: 'plant', kind: 'meter', name: 'Row', deviceId: 'm-row-cost' },
        ],
      }),
    });
    expect(put.statusCode).toBe(200);
    // the first piece of this period ends at 10:00 on the day of the gap
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/cost?nodeIds=n-row&from=2025-01-07T10:00:00.000Z&to=${z('14:00').toISOString()}`,
    });
    expect(res.statusCode).toBe(200);
    const r = res.json() as { offpeakKwh: number; peakKwh: number };
    expect(r.offpeakKwh + r.peakKwh).toBeCloseTo(390, 6);
  });

  it('data hours over many months, read in pieces, add up the same', async () => {
    await retire('m-cut', z('10:30'));
    const hours = await repo.dataHours(
      [cutId],
      new Date('2024-12-01T00:00:00Z'),
      new Date('2025-07-01T00:00:00Z'),
    );
    expect(hours.reduce((a, h) => a + h.minutes, 0)).toBe(390);
    expect(new Set(hours.map((h) => h.ts.getTime())).size).toBe(hours.length);
  });

  it('no minute is lost where one piece of 62 days ends and the next begins', async () => {
    const id = await addMeter('m-seam');
    // four hours of readings across site midnight of 2025-03-10, 62 days after the window starts
    await run(id, new Date('2025-03-09T17:00:00Z'), 240);
    await compute(`id = ${id}`);
    const hours = await repo.dataHours(
      [id],
      new Date('2025-01-06T19:00:00Z'),
      new Date('2025-03-20T00:00:00Z'),
    );
    expect(hours.reduce((a, h) => a + h.minutes, 0)).toBe(240);
  });

  it('whole days a retired meter goes on sending after its date are not data', async () => {
    const id = await addMeter('m-after');
    // a second meter without readings, so that the window has days after the date to look at
    const other = await addMeter('m-silent');
    await run(id, z('04:00'), 4 * 1440);
    await compute(`id = ${id}`);
    await retire('m-after', z('10:30'));
    const hours = await repo.dataHours([id, other], z('00:00'), new Date('2025-03-16T00:00:00Z'));
    expect(hours.reduce((a, h) => a + h.minutes, 0)).toBe(390);
  });

  it('a counter rollover before the date is counted in the cut hour', async () => {
    const id = await addMeter('m-roll');
    await sql(`UPDATE tag SET meta = '{"rollover_modulus":"1000000"}' WHERE id = $1`, [id]);
    await run(id, z('10:00'), 9, 990_000);
    await run(id, z('10:10'), 50);
    await compute(`id = ${id}`);
    const [row] = await sql(`SELECT status FROM energy_1m WHERE tag_id = $1 AND bucket = $2`, [
      id,
      z('10:09').toISOString(),
    ]);
    expect(row).toMatchObject({ status: 3 });
    await retire('m-roll', z('10:30'));
    expect(await total(id)).toBe(30);
  });

  describe('200 different dates in one period', () => {
    const ids: number[] = [];
    const window = [z('04:00'), z('14:00')] as const;
    /** minutes meter n counts from 05:00 on: 1 to 200 */
    const minutes = (n: number) => 60 + n;

    beforeAll(async () => {
      for (let n = 1; n <= 200; n++) ids.push(await addMeter(`x-${n}`));
      await sql(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT TIMESTAMPTZ '2025-03-10T04:00:00Z' + i * INTERVAL '1 minute', t.id, 1000 * i, 0
           FROM tag t CROSS JOIN generate_series(0, 300) AS i WHERE t.device_id LIKE 'x-%'`,
      );
      await compute(`device_id LIKE 'x-%'`);
      await sql(`UPDATE device SET enabled = false WHERE id LIKE 'x-%'`);
      // a date of its own for every meter; meters 180 to 200 on whole and half hours among them
      await sql(
        `INSERT INTO app.device_retirement (device_id, retired_at)
         SELECT id, TIMESTAMPTZ '2025-03-10T05:00:00Z' + substring(id from 3)::int * INTERVAL '1 minute'
           FROM device WHERE id LIKE 'x-%'`,
      );
    }, 300_000);

    /** Runs `f` and says how many queries of the repository were open at once, at most. */
    const atOnce = async <T>(f: () => Promise<T>) => {
      let open = 0;
      let most = 0;
      const query = db.query.bind(db);
      const spy = jest.spyOn(db, 'query').mockImplementation(async (text, params) => {
        most = Math.max(most, ++open);
        try {
          return await query(text, params);
        } finally {
          open--;
        }
      });
      try {
        return { value: await f(), most };
      } finally {
        spy.mockRestore();
      }
    };

    it('energy answers with at most two connections, and a plain request beside it answers', async () => {
      const { value, most } = await atOnce(() =>
        Promise.all([repo.energy(ids, ...window, 'day'), repo.listDevices()]),
      );
      const [rows] = value;
      expect(rows).toHaveLength(200);
      const by = new Map(rows.map((r) => [r.tag_id, Number(r.energy) / 1000]));
      expect(ids.map((id) => by.get(id))).toEqual(ids.map((_, i) => minutes(i + 1)));
      expect(rows.every((r) => r.complete)).toBe(true);
      // two for energy and one for the plain request
      expect(most).toBeLessThanOrEqual(3);
    });

    it('data hours and the long gaps do not open a query per date', async () => {
      const hours = await atOnce(() => repo.dataHours(ids, ...window));
      expect(hours.most).toBeLessThanOrEqual(2);
      // the meter retired last (08:20) has every minute before its date
      expect(hours.value.reduce((a, h) => a + h.minutes, 0)).toBe(260);
      const gaps = await atOnce(() => repo.unallocated(ids, ...window));
      expect(gaps.value).toEqual([]);
      expect(gaps.most).toBeLessThanOrEqual(2);
    });
  });
});
