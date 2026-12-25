import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { TariffChangeService } from '../src/cost/tariff-change.service';
import { Fixture, createFixture } from './db-fixture';
import { saveVersion, type Send } from './tariff-save';

/**
 * The preview's demand figures and how long a confirmation and the kept months stay good (F-6, review of #375). One
 * main meter: 60 kWh in every hour of 10 and 20 November 2026, 500 kW of demand on the 12th, 250 kW in July with no
 * energy at all. The clock is pinned to 2026-12-15 12:30. By hand, November, rates B from the 16th:
 *   old: energy 33,600; MDI 500 x 1,000 = 500,000; fixed 30,000; total 563,600
 *   new: energy 38,400; MDI 500 x (1,000 + 1,500) / 2 = 625,000; fixed 45,000; total 708,400
 */
const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const START = Date.parse('2026-12-15T12:30:00+05:00');
const A = {
  schemaVersion: 1,
  currency: 'PKR',
  peakWindows: [{ startHour: 18, endHour: 22 }],
  peakRatePerKwh: 20,
  offPeakRatePerKwh: 10,
  mdiRatePerKw: 1000,
  fixedChargePerMonth: 30000,
};
const B = {
  ...A,
  peakWindows: [{ startHour: 17, endHour: 21 }],
  peakRatePerKwh: 30,
  offPeakRatePerKwh: 12,
  mdiRatePerKw: 1500,
  fixedChargePerMonth: 60000,
};
const CHANGE = { effectiveFrom: '2026-11-16', tariff: B };

type Parts = Record<'energy' | 'mdi' | 'fixed' | 'total', number | null>;
type Preview = {
  confirmRequired: boolean;
  confirm: string | null;
  asOf: string;
  months: { month: string; old: Parts; new: Parts }[];
  pending?: { done: number; total: number };
};

describe('tariff change preview: demand, late readings and old confirmations (PostgreSQL)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let service: TariffChangeService;
  let stageMs: number;
  let julyOnly: Preview;

  const sql = async (q: string, params: unknown[] = []) => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(q, params);
    } finally {
      await c.end();
    }
  };
  const refresh = async () => {
    for (const cagg of ['energy_1h', 'energy_1d', 'sample_1h', 'sample_1d']) {
      await sql(
        `CALL refresh_continuous_aggregate('${cagg}', '2026-06-01T00:00:00Z'::timestamptz, '2027-02-01T00:00:00Z'::timestamptz)`,
      );
    }
  };
  /** `kW` for one minute. */
  const demand = async (at: string, kw: number) => {
    await sql(
      `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
       SELECT $1::timestamp AT TIME ZONE 'Asia/Karachi', id, $2, $2, $2, 60, 60, 0 FROM tag WHERE key = 'p_dmd_present'`,
      [at, kw * 1000],
    );
    await refresh();
  };
  /**
   * Counter readings of the minutes `from`..`to` after `start`; `value` (SQL, of the minute `i`) is the counter, and
   * energy is computed for the days around.
   */
  const readings = async (start: string, from: number, to: number, value: string) => {
    await sql(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT ($1::timestamp AT TIME ZONE 'Asia/Karachi') + i * INTERVAL '1 minute', t.id, (${value})::bigint, 0
         FROM generate_series(${from}, ${to}) AS i
        CROSS JOIN (SELECT id FROM tag WHERE key = 'e_act_del') t`,
      [start],
    );
    await compute(start);
  };
  const compute = async (day: string) => {
    await sql(
      `SELECT ems_compute_energy(($1::timestamp AT TIME ZONE 'Asia/Karachi') - INTERVAL '1 day',
                                 ($1::timestamp AT TIME ZONE 'Asia/Karachi') + INTERVAL '2 days')`,
      [day],
    );
    await refresh();
  };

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
  const preview = async (body: Record<string, unknown> = { action: 'create', ...CHANGE }) => {
    const r = await send('POST', '/cost/tariff/versions/preview', body);
    expect(r.status).toBe(200);
    return r.body as Preview;
  };
  const SINCE_JULY = { effectiveFrom: '2026-07-01', tariff: B };
  /** As the page does: ask until no month is pending. */
  const whole = async (change = SINCE_JULY) => {
    const ask = () => preview({ action: 'create', ...change });
    let p = await ask();
    while (p.pending) p = await ask();
    return p;
  };
  const save = (confirm: string | null, change = CHANGE) =>
    send('POST', '/cost/tariff/versions', { ...change, confirm });
  const nov = (p: Preview) => p.months.find((m) => m.month === '2026-11')!;
  const refusedAsChanged = async (confirm: string | null, change = CHANGE) => {
    const r = await save(confirm, change);
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/figures changed/);
    return r.body.details as Preview;
  };

  beforeAll(async () => {
    jest.useFakeTimers({
      now: START,
      advanceTimers: true,
      doNotFake: [
        'nextTick',
        'setImmediate',
        'setTimeout',
        'setInterval',
        'clearTimeout',
        'clearInterval',
        'queueMicrotask',
      ],
    });
    fixture = await createFixture(adminDsn);
    await sql(
      `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    await sql(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ('p-main', 's1', 'Preview main', 'generic', 72, 'tcp1', true)`,
    );
    await sql(
      `INSERT INTO tag (device_id, key, unit, is_counter)
       VALUES ('p-main', 'e_act_del', 'Wh', true), ('p-main', 'p_dmd_present', 'W', false)`,
    );
    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'off',
      liveUrl: undefined,
      weatherEnabled: false,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    service = app.get(TariffChangeService);
    stageMs = service.stageMs;
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: { [CSRF_HEADER]: CSRF_VALUE, 'content-type': 'application/json', 'if-match': '0' },
      payload: JSON.stringify({
        siteId: 's1',
        nodes: [
          { id: 'plant', parentId: null, kind: 'site', name: 'Plant' },
          {
            id: 'main',
            parentId: 'plant',
            kind: 'meter',
            name: 'Main',
            deviceId: 'p-main',
            isTotal: true,
          },
        ],
      }),
    });
    expect(put.statusCode).toBe(200);
    await demand('2026-07-08 10:00', 250);
    julyOnly = await preview({ action: 'create', tariff: A });
    await readings('2026-11-10 00:00', 0, 1440, '1000000 + 1000 * i');
    await readings('2026-11-20 00:00', 0, 1440, '2440000 + 1000 * i');
    await demand('2026-11-12 10:00', 500);
    expect((await saveVersion(send, { tariff: A })).status).toBe(201);
  });

  afterEach(() => {
    service.stageMs = stageMs;
    jest.setSystemTime(START);
  });

  afterAll(async () => {
    jest.useRealTimers();
    await app?.close();
    await fixture?.drop();
  });

  it('a month with demand and no energy is a month with data: it must be confirmed', () => {
    expect(julyOnly.confirmRequired).toBe(true);
    expect(julyOnly.months[0]).toMatchObject({
      month: '2026-07',
      new: { energy: null, mdi: 250000, fixed: 30000 },
    });
  });

  it('shows the demand charge by hand figures', async () => {
    const p = await preview();
    expect(nov(p).old).toEqual({ energy: 33600, mdi: 500000, fixed: 30000, total: 563600 });
    expect(nov(p).new).toEqual({ energy: 38400, mdi: 625000, fixed: 45000, total: 708400 });
  });

  it('late demand with no new energy: the old confirmation is refused with the new figure', async () => {
    const p = await preview();
    await demand('2026-11-12 11:00', 800);
    expect(nov(await refusedAsChanged(p.confirm)).old.mdi).toBe(800000);
  });

  it('energy that moves to other hours with the same month total is seen', async () => {
    const p = await preview();
    const shift = (hour: string, wh: number) =>
      sql(
        `UPDATE energy_1m SET delta = delta + $2
          WHERE bucket >= $1::timestamp AT TIME ZONE 'Asia/Karachi'
            AND bucket < ($1::timestamp AT TIME ZONE 'Asia/Karachi') + INTERVAL '1 hour'`,
        [hour, wh],
      );
    await shift('2026-11-10 19:00', 500);
    await shift('2026-11-10 10:00', -500);
    await refresh();
    expect(nov(await refusedAsChanged(p.confirm)).old.energy).not.toBe(nov(p).old.energy);
  });

  it('buffered readings after an outage are seen', async () => {
    // readings missing from 14:00 to 22:00: the energy of the gap is spread evenly
    const curve = '3880000 + CASE WHEN i <= 840 OR i >= 1320 THEN 1000 * i';
    await readings('2026-11-25 00:00', 0, 840, `${curve} END`);
    await readings('2026-11-25 00:00', 1320, 1440, `${curve} END`);
    const p = await preview();
    // the buffered readings arrive: most of it was used late in the gap, in the peak hours
    await readings(
      '2026-11-25 00:00',
      841,
      1319,
      `${curve} ELSE 840000 + 480000 * power((i - 840) / 480.0, 3) END`,
    );
    expect(nov(await refusedAsChanged(p.confirm)).old.energy).not.toBe(nov(p).old.energy);
  });

  it('a large site: late demand is seen by the save although the months were kept', async () => {
    service.stageMs = 0;
    const p = await whole();
    await demand('2026-11-12 12:00', 900);
    const again = await save(p.confirm, SINCE_JULY);
    expect(again.status).toBe(409);
    // only November is priced again; the kept months leave the save inside one request
    expect(nov(again.body.details).old.mdi).toBe(900000);
  });

  it('a large site: a corrected demand unit is seen by the save although the months were kept', async () => {
    service.stageMs = 0;
    const p = await whole();
    const unit = (u: string) => sql(`UPDATE tag SET unit = '${u}' WHERE key = 'p_dmd_present'`);
    await unit('kW');
    try {
      const again = await save(p.confirm, SINCE_JULY);
      expect(again.status).toBe(409);
    } finally {
      await unit('W');
    }
  });

  it('kept months expire: the save asks for the figures to be worked out again, at once', async () => {
    service.stageMs = 0;
    const p = await whole();
    jest.setSystemTime(START + 16 * 60_000);
    const r = await save(p.confirm, SINCE_JULY);
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/calculated again.*Wait until the months are shown/);
    expect(r.body.details).toMatchObject({ confirmRequired: true, confirm: null, months: [] });
    expect(r.body.details.pending.total).toBeGreaterThan(r.body.details.pending.done);
  });

  it('a confirmation older than an hour is refused with a fresh preview', async () => {
    const p = await preview();
    jest.setSystemTime(START + 61 * 60_000);
    const r = await save(p.confirm);
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/more than an hour old/);
    expect(r.body.details.confirm).not.toBeNull();
    expect(r.body.details.confirm).not.toBe(p.confirm);
  });

  it('a confirmation of the month before is refused', async () => {
    jest.setSystemTime(Date.parse('2026-12-31T23:50:00+05:00'));
    const p = await preview();
    jest.setSystemTime(Date.parse('2027-01-01T00:10:00+05:00'));
    expect((await save(p.confirm)).status).toBe(409);
    expect((await send('GET', '/cost/tariff/versions')).body.versions).toHaveLength(1);
  });

  it('the running month is priced up to the last settled hour only', async () => {
    // 10:00 to 12:00 today; at 12:30 the hour from 11:00 is not settled yet
    await readings('2026-12-15 00:00', 600, 720, '9000000 + 1000 * i');
    const p = await preview();
    expect(p.asOf).toBe('2026-12-15T11:00:00+05:00');
    expect(p.months.find((m) => m.month === '2026-12')!.old.energy).toBe(600);
  });
});
