import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';
import { saveVersion } from './tariff-save';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/*
 * Golden numbers (plan item E-1): the figures a client compares with the bill, on a real database. Every expected
 * value is worked out by hand in docs/ops/golden-numbers.md, under the same example number as the test. Never
 * change an expected value to what the program prints: redo the hand calculation first.
 *
 * All times are Pakistan time (+05:00), November 2026 unless a date is written out. The program's clock is pinned,
 * so today's date never matters; example 18 alone uses the database's own clock, and only counts back from it.
 */
const NOW = new Date('2027-02-01T12:00:00+05:00');

const RATES_A = {
  schemaVersion: 1,
  currency: 'PKR',
  peakWindows: [{ startHour: 18, endHour: 22 }],
  peakRatePerKwh: 40,
  offPeakRatePerKwh: 30,
  mdiRatePerKw: 1000,
  fixedChargePerMonth: 30000,
};
/** From 21 November: 20 days at the old rates, 10 at the new ones. */
const RATES_B = {
  ...RATES_A,
  peakRatePerKwh: 50,
  offPeakRatePerKwh: 35,
  mdiRatePerKw: 1200,
  fixedChargePerMonth: 60000,
};

const at = (day: number, hhmm: string) =>
  `2026-11-${String(day).padStart(2, '0')}T${hhmm}:00+05:00`;
const range = (from: string, to: string) =>
  `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;

const METERS = [
  'flat',
  'tou',
  'gap',
  'reset',
  'live',
  'retired',
  'rate',
  'inc',
  'f1',
  'f2',
  'avg',
  'pf1',
  'pf2',
  'co2',
  'nodate',
  'bad',
  'roll',
  'mwh',
  'long',
  'shift',
  'da',
  'db',
  'months',
  'two',
  'job',
  'edge',
  'mid',
  'swap-old',
  'swap-new',
];

describe('golden numbers (E-1)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    // only the date is pinned; timers stay real (the database driver needs them)
    jest.useFakeTimers({
      now: NOW,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    fixture = await createFixture(adminDsn);
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(
        `SELECT alter_job(job_id, scheduled => false)
           FROM timescaledb_information.jobs WHERE job_id >= 1000`,
      );
      for (const [k, id] of METERS.entries()) {
        await c.query(
          `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
           VALUES ($1, 's1', $1, 'generic', $2, 'tcp1', true)`,
          [id, 100 + k],
        );
        await c.query(
          `INSERT INTO tag (device_id, key, unit, is_counter) VALUES
             ($1, 'e_act_del', 'Wh', true), ($1, 'e_react_del', 'VARh', true),
             ($1, 'p_dmd_present', 'kW', false)`,
          [id],
        );
      }

      /**
       * One reading a minute from `from` for `minutes` minutes (so minutes + 1 readings), the counter starting at
       * `start` and rising `step` watt-hours each minute.
       */
      const run = (
        dev: string,
        from: string,
        minutes: number,
        start: number,
        step: number,
        key = 'e_act_del',
      ) =>
        c.query(
          `INSERT INTO counter_reading (time, tag_id, value, quality)
           SELECT $1::timestamptz + i * INTERVAL '1 minute', t.id, $2::bigint + $3::bigint * i, 0
             FROM generate_series(0, $4::int) AS i
             JOIN tag t ON t.device_id = $5 AND t.key = $6`,
          [from, start, step, minutes, dev, key],
        );
      /**
       * The meter's own demand reading for one hour: the highest value in every minute is `kw`, the average of the
       * minute is lower. `kw` is in the unit of the meter's demand tag.
       */
      const demand = (dev: string, from: string, kw: number, key = 'p_dmd_present') =>
        c.query(
          `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
           SELECT $1::timestamptz + i * INTERVAL '1 minute', t.id, 0.9 * $2::int, 0.9 * $2::int, $2::int,
                  6, 6, 0
             FROM generate_series(0, 59) AS i
             JOIN tag t ON t.device_id = $3 AND t.key = $4`,
          [from, kw, dev, key],
        );
      /** One single reading; quality 0 is good. */
      const reading = (dev: string, time: string, value: number, quality = 0) =>
        c.query(
          `INSERT INTO counter_reading (time, tag_id, value, quality)
           SELECT $1::timestamptz, t.id, $2::bigint, $3::int
             FROM tag t WHERE t.device_id = $4 AND t.key = 'e_act_del'`,
          [time, value, quality, dev],
        );

      // 13: this meter's counter is in MWh; 16, 17: db reports demand in W, da also has instant power
      await c.query(`UPDATE tag SET unit = 'MWh' WHERE device_id = 'mwh' AND key = 'e_act_del'`);
      await c.query(`UPDATE tag SET unit = 'W' WHERE device_id = 'db' AND key = 'p_dmd_present'`);
      await c.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ('da', 'p_total', 'kW', false)`,
      );
      // 12: this meter's counter starts again from 0 after 999,999 Wh
      await c.query(
        `UPDATE tag SET meta = '{"rollover_modulus":"1000000"}'
          WHERE device_id = 'roll' AND key = 'e_act_del'`,
      );

      // 1: a whole day at 1 kWh a minute
      await run('flat', at(10, '00:00'), 1440, 0, 1000);
      // 2: 17:00 to 23:00 at 1 kWh a minute
      await run('tou', at(12, '17:00'), 360, 0, 1000);
      // 3: only two readings, 17:00 and 19:00, 120 kWh apart
      await run('gap', at(13, '17:00'), 0, 0, 0);
      await run('gap', at(13, '19:00'), 0, 120_000, 0);
      // 4: the counter shows 5,029 kWh at 10:29 and restarts at 5 kWh at 10:30
      await run('reset', at(10, '10:00'), 29, 5_000_000, 1000);
      await run('reset', at(10, '10:30'), 30, 5000, 1000);
      // 5: both meters run 10:00 to 11:00 on 10 November and 00:00 to 01:00 on the 11th
      for (const dev of ['live', 'retired']) {
        await run(dev, at(10, '10:00'), 60, 0, 1000);
        await run(dev, at(11, '00:00'), 60, 60_000, 1000);
      }
      // 6: 120 kW for an hour under the old rates, 240 kW for an hour under the new ones
      await run('rate', at(10, '10:00'), 60, 0, 2000);
      await run('rate', at(22, '10:00'), 60, 120_000, 4000);
      await demand('rate', at(10, '10:00'), 120);
      await demand('rate', at(22, '10:00'), 240);
      await run('rate', at(22, '18:00'), 60, 360_000, 2000);
      await demand('rate', at(22, '18:00'), 120);
      // 7: incomer 100 kWh, feeders 60 and 30 kWh, over the same 100 minutes
      await run('inc', at(10, '10:00'), 100, 0, 1000);
      await run('f1', at(10, '10:00'), 100, 0, 600);
      await run('f2', at(10, '10:00'), 100, 0, 300);
      // 8: one whole production day (06:00 to 06:00) and half of the next, 1 kWh a minute
      // (silent from 12:00 to 15:00 on the 4th; the counter keeps counting, so those 3 hours are estimated)
      await run('avg', at(3, '06:00'), 1440 + 360, 0, 1000);
      await run('avg', at(4, '15:00'), 180, 1_980_000, 1000);
      // 9: an hour on the 14th and one on the 15th; pf1 4 kWh and 3 kvarh a minute, pf2 1 kWh a minute and no reactive energy
      await run('pf1', at(14, '10:00'), 60, 0, 4000);
      await run('pf1', at(14, '10:00'), 60, 0, 3000, 'e_react_del');
      await run('pf2', at(14, '10:00'), 60, 0, 1000);
      await run('pf2', at(14, '10:00'), 60, 0, 0, 'e_react_del');
      await run('pf2', at(15, '10:00'), 60, 60_000, 3000);
      await run('pf2', at(15, '10:00'), 60, 0, 4000, 'e_react_del');
      // 10: 10 kWh a minute for 100 minutes
      await run('co2', at(10, '10:00'), 100, 0, 10_000);
      // 9: a meter with active energy but no reactive reading
      await run('f2', at(14, '10:00'), 60, 30_000, 1000);

      // 5: a retired meter with no retirement date
      await run('nodate', at(10, '10:00'), 60, 0, 1000);
      // 11: an hour at 1 kWh a minute, then two more readings inside the last minute: a good one and a bad one
      await run('bad', at(10, '10:00'), 60, 0, 1000);
      await reading('bad', '2026-11-10T11:00:30+05:00', 60_500);
      await reading('bad', '2026-11-10T11:00:45+05:00', 9_000_000, 3);
      // 12: 990 kWh rising to 999, then 0 rising to 10
      await run('roll', at(10, '10:00'), 9, 990_000, 1000);
      await run('roll', at(10, '10:10'), 10, 0, 1000);
      // 13: 100 MWh at 10:00, 101 MWh at 11:00
      await reading('mwh', at(10, '10:00'), 100);
      await reading('mwh', at(10, '11:00'), 101);
      // 14: one minute of data, nine days of silence, one minute of data; 100 kWh went by meanwhile
      await run('long', at(1, '10:00'), 1, 0, 1000);
      await run('long', at(10, '10:01'), 1, 101_000, 1000);
      // 15: 1, 2 and 3 kWh a minute in shifts A, B and C of 5 November, then 1 kWh a minute in shift A of the 6th
      await run('shift', at(5, '06:00'), 480, 0, 1000);
      await run('shift', at(5, '14:01'), 479, 482_000, 2000);
      await run('shift', at(5, '22:01'), 479, 1_443_000, 3000);
      await run('shift', at(6, '06:01'), 479, 2_881_000, 1000);
      // 16, 17: two meters whose highest demand comes in different hours; da's instant power peaks higher
      await run('da', at(18, '10:00'), 60, 0, 4000);
      await run('da', at(18, '11:01'), 59, 242_000, 2000);
      await run('db', at(18, '10:00'), 60, 0, 1000);
      await run('db', at(18, '11:01'), 59, 63_000, 3000);
      await demand('da', at(18, '10:00'), 240);
      await demand('da', at(18, '11:00'), 120);
      await demand('da', at(18, '10:00'), 300, 'p_total');
      await demand('db', at(18, '10:00'), 60_000);
      await demand('db', at(18, '11:00'), 180_000);

      // 21: 1 kWh a minute from 23:00 on 20 November to 01:00 on the 21st, when the new rates start
      await run('edge', at(20, '23:00'), 120, 0, 1000);
      // 19: a steady 1 kWh a minute from 06:00 to 23:00 on 5 January 2027
      await run('two', '2027-01-05T06:00:00+05:00', 17 * 60, 0, 1000);
      // 20: 300 kW for an hour on 30 November, 180 kW for an hour on 10 December
      await run('months', at(30, '10:00'), 60, 0, 5000);
      await run('months', '2026-12-10T10:00:00+05:00', 60, 300_000, 3000);
      await demand('months', at(30, '10:00'), 300);
      await demand('months', '2026-12-10T10:00:00+05:00', 180);

      // 22: a steady 60 kW from 10:00 to 11:00 on 26 November; retired at 10:30
      await run('mid', at(26, '10:00'), 60, 0, 1000);

      // 23: the old and the new meter both send a steady 60 kW from 10:00 to 11:00 on 27 November
      await run('swap-old', at(27, '10:00'), 60, 0, 1000);
      await run('swap-new', at(27, '10:00'), 60, 0, 1000);

      // the gap rule starts at the migration's own time; this data may be older, so move it back
      await c.query(`UPDATE ems_gap_spread_setting SET effective_from = '2000-01-01+00'`);
      await c.query(`SELECT ems_compute_energy($1, $2)`, [
        '2026-11-01T00:00:00Z',
        '2027-01-10T00:00:00Z',
      ]);
      for (const cagg of ['energy_1h', 'energy_1d']) {
        await c.query(
          `CALL refresh_continuous_aggregate('${cagg}', '2026-10-01T00:00:00Z'::timestamptz, '2027-01-15T00:00:00Z'::timestamptz)`,
        );
      }
      // 5: retired at the start of 11 November; 'nodate' is retired with no date
      await c.query(`UPDATE device SET enabled = false WHERE id IN ('retired', 'nodate', 'mid')`);
      await c.query(
        `INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('mid', $1)`,
        [at(26, '10:30')],
      );
      await c.query(
        `INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('retired', $1)`,
        [at(11, '00:00')],
      );
      // 23: the old meter counted to 10:30, the new one from 10:50
      await c.query(
        `INSERT INTO app.meter_replacement (id, site_id, node_id, old_device_id, new_device_id, old_end_at, new_start_at)
         VALUES (gen_random_uuid(), 's1', 'n-swap-new', 'swap-old', 'swap-new', $1, $2)`,
        [at(27, '10:30'), at(27, '10:50')],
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

    const node = (
      id: string,
      parentId: string | null,
      kind: string,
      extra: Record<string, unknown> = {},
    ) => ({ id, parentId, kind, name: id, ...extra });
    const meter = (id: string, parentId = 'plant', extra: Record<string, unknown> = {}) =>
      node(`n-${id}`, parentId, 'meter', { deviceId: id, ...extra });
    await send(
      'PUT',
      '/hierarchy',
      {
        siteId: 's1',
        nodes: [
          node('plant', null, 'site'),
          ...[
            'flat',
            'tou',
            'gap',
            'reset',
            'rate',
            'avg',
            'pf1',
            'pf2',
            'co2',
            'bad',
            'roll',
            'mwh',
            'long',
            'shift',
            'months',
            'swap-new',
            'two',
            'edge',
            'mid',
          ].map((id) => meter(id)),
          node('dmd-area', 'plant', 'area'),
          meter('da', 'dmd-area'),
          meter('db', 'dmd-area'),
          node('ret-area', 'plant', 'area'),
          meter('live', 'ret-area'),
          meter('retired', 'ret-area'),
          meter('nodate', 'ret-area'),
          node('bal-area', 'plant', 'area'),
          meter('inc', 'bal-area', { isTotal: true }),
          meter('f1', 'bal-area'),
          meter('f2', 'bal-area'),
        ],
      },
      { 'if-match': '0' },
    );
    // saved as the page saves them: a past month with data is confirmed from its preview
    const addRates = async (change: { tariff: unknown; effectiveFrom?: string }) => {
      const res = await saveVersion(async (method, url, body) => {
        const r = await app.inject({
          method,
          url: `/api/v1${url}`,
          headers: body === undefined ? {} : { 'content-type': 'application/json' },
          ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
        });
        return { status: r.statusCode, body: r.json() };
      }, change);
      if (res.status >= 300) throw new Error(`rates: ${res.status} ${res.body.message}`);
    };
    await addRates({ tariff: RATES_A });
    await addRates({ tariff: RATES_B, effectiveFrom: '2026-11-21' });
    // 19: from January 2027 there are two peak windows a day
    await addRates({
      tariff: {
        ...RATES_B,
        peakWindows: [
          { startHour: 7, endHour: 9 },
          { startHour: 18, endHour: 22 },
        ],
      },
      effectiveFrom: '2027-01-01',
    });
    await send('PUT', '/settings/site/s1', {
      emissionFactorKgPerKwh: 0.5,
      contractMdiKw: 600,
    });
  }, 600_000);

  afterAll(async () => {
    jest.useRealTimers();
    await app?.close();
    await fixture?.drop();
  });

  async function send(
    method: 'PUT' | 'POST',
    url: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: { ...headers, 'content-type': 'application/json' },
      payload: JSON.stringify(body),
    });
    if (res.statusCode >= 300) throw new Error(`${method} ${url}: ${res.statusCode} ${res.body}`);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return res.json() as any;
  }
  async function get(url: string) {
    const res = await app.inject({ method: 'GET', url: `/api/v1${url}` });
    expect(res.statusCode).toBe(200);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return res.json() as any;
  }
  const energy = async (dev: string, from: string, to: string, grain = 'day') =>
    (await get(`/energy/nodes?tagKey=e_act_del&deviceId=${dev}&grain=${grain}&${range(from, to)}`))
      .devices[0];
  const cost = (nodeId: string, from: string, to: string) =>
    get(`/cost?nodeIds=${nodeId}&${range(from, to)}`);
  const report = async (template: string, devices: string[], from: string, to: string) => {
    const model = await send('POST', '/reports/preview', {
      template,
      sources: devices.map((id) => ({ kind: 'device', id })),
      period: 'custom',
      from,
      to,
      rollup: 'day',
    });
    const kpis = model.kpis as { label: string; value: string; note?: string }[];
    return (label: string) => kpis.find((k) => k.label === label);
  };

  it('1. a flat day: 60 kWh every hour, 1,440 kWh in the day', async () => {
    const day = await energy('flat', at(10, '00:00'), at(11, '00:00'));
    expect(day.total).toBeCloseTo(1440, 6);
    const hours = await energy('flat', at(10, '00:00'), at(11, '00:00'), 'hour');
    expect(hours.series.map((b: { energyKwh: number }) => b.energyKwh)).toEqual(Array(24).fill(60));
  });

  it('2. peak and off-peak: 240 kWh at 40 and 120 kWh at 30, total 14,200', async () => {
    const r = await cost('n-tou', at(12, '00:00'), at(13, '00:00'));
    expect(r).toMatchObject({ peakKwh: 240, offpeakKwh: 120 });
    // total = energy 13,200 + one day of the fixed charge 1,000; no demand reading, so no MDI.
    // Owner answer 168: the fixed charge belongs to the bill, not to a meter; without it 13,200 (changes with F-4)
    expect(r.mdiPeakKw).toBeNull();
    expect(r.totals).toEqual({ peak: 9600, offpeak: 3600, mdi: null, fixed: 1000, total: 14200 });
  });

  it('3. a gap across the peak start: 120 kWh split 60 off-peak and 60 peak, total 5,200', async () => {
    const r = await cost('n-gap', at(13, '00:00'), at(14, '00:00'));
    expect(r).toMatchObject({ peakKwh: 60, offpeakKwh: 60 });
    // total = energy 4,200 + one day of the fixed charge 1,000; no demand reading, so no MDI.
    // Owner answer 168: the fixed charge belongs to the bill, not to a meter; without it 4,200 (changes with F-4)
    expect(r.mdiPeakKw).toBeNull();
    expect(r.totals).toEqual({ peak: 2400, offpeak: 1800, mdi: null, fixed: 1000, total: 5200 });
  });

  it('4. a counter reset: 59 kWh, the minute of the reset is not counted', async () => {
    const d = await energy('reset', at(10, '00:00'), at(11, '00:00'));
    expect(d.total).toBeCloseTo(59, 6);
    expect(d.series[0]).toMatchObject({ nReset: 1, complete: false });
  });

  it('5. a retired meter counts only before its retirement date: 180 kWh', async () => {
    const areaTotal = async (from: string, to: string) => {
      const r = await get(`/energy/nodes?tagKey=e_act_del&grain=day&${range(from, to)}`);
      return r.nodes.find((n: { nodeId: string }) => n.nodeId === 'ret-area').total as number;
    };
    expect(await areaTotal(at(10, '00:00'), at(12, '00:00'))).toBeCloseTo(180, 6);
    // a period that starts after the retirement date has the live meter only
    expect(await areaTotal(at(11, '00:00'), at(12, '00:00'))).toBeCloseTo(60, 6);
    const c = await cost('ret-area', at(10, '00:00'), at(12, '00:00'));
    expect(c).toMatchObject({ offpeakKwh: 180, peakKwh: 0 });
    expect(c.totals.offpeak).toBe(5400);
    // after the date the retired meter is out of the sum: 60 x 30, and it is not reported as missing
    const later = await cost('ret-area', at(11, '00:00'), at(12, '00:00'));
    expect(later.totals.offpeak).toBe(1800);
    expect(later.warnings.join(' ')).not.toContain('partial');
  });

  it('22. a meter retired at 10:30 counts to 10:30: 30 kWh in that hour, not 60', async () => {
    const hours = await energy('mid', at(26, '10:00'), at(26, '11:00'), 'hour');
    expect(hours.series).toEqual([expect.objectContaining({ energyKwh: 30, complete: true })]);
    expect((await energy('mid', at(26, '00:00'), at(27, '00:00'))).total).toBe(30);
    const c = await cost('n-mid', at(26, '00:00'), at(27, '00:00'));
    expect(c).toMatchObject({ offpeakKwh: 30, peakKwh: 0 });
    expect(c.totals.offpeak).toBe(1050);
  });

  it('23. a replaced meter, 60 kW, old to 10:30 and new from 10:50: 40 kWh in 40 of 60 minutes', async () => {
    const hour = await energy('swap-new', at(27, '10:00'), at(27, '11:00'), 'hour');
    expect(hour.series).toEqual([
      expect.objectContaining({
        energyKwh: 40,
        minutes: 40,
        expectedMinutes: 60,
        complete: false,
      }),
    ]);
    const bill = await cost('n-swap-new', at(27, '10:00'), at(27, '11:00'));
    expect(bill).toMatchObject({ offpeakKwh: 40, peakKwh: 0 });
    expect(bill.totals.offpeak).toBe(1400);
  });

  it('6. a rate change: fixed charge and MDI are shared by days, one MDI for the month', async () => {
    // Shared by days: owner answer 147, "to be checked against a client bill from a month where rates changed"
    const r = await cost('n-rate', at(1, '00:00'), '2026-12-01T00:00:00+05:00');
    expect(r).toMatchObject({ offpeakKwh: 360, peakKwh: 120, mdiPeakKw: 240 });
    expect(r.totals).toEqual({
      offpeak: 12000,
      peak: 6000,
      mdi: 256000,
      fixed: 40000,
      total: 314000,
    });
  });

  it('7. energy balance: 100 in, 60 and 30 out, 10 kWh (10 %) not accounted for', async () => {
    const r = await get(
      `/nodes/bal-area/energy-balance?grain=day&${range(at(10, '00:00'), at(11, '00:00'))}`,
    );
    expect(r.summary).toMatchObject({
      incomerKwh: 100,
      childrenKwh: 90,
      residualKwh: 10,
      residualPct: 10,
    });
    // the area's own figure is its total meter, not the total meter plus the feeders
    const n = await get(
      `/energy/nodes?tagKey=e_act_del&grain=day&${range(at(10, '00:00'), at(11, '00:00'))}`,
    );
    const area = n.nodes.find((x: { nodeId: string }) => x.nodeId === 'bal-area');
    expect(area.total).toBeCloseTo(100, 6);
    const c = await cost('bal-area', at(10, '00:00'), at(11, '00:00'));
    expect(c.totals.offpeak).toBe(3000);
  });

  it('8. average per day: 2,160 kWh over 1.5 days with data = 1,440 per day', async () => {
    const kpi = await report('energy_usage', ['avg'], at(3, '06:00'), at(5, '06:00'));
    expect(kpi('Total energy')?.value).toBe('2,160');
    expect(kpi('Average per production day')).toMatchObject({
      value: '1,440',
      note: 'data for 1.5 of 2 production days. Includes 3 h of estimated energy (from meter counter)',
    });
  });

  it('9. power factor: energies are added first, over meters and days: 0.753', async () => {
    // f2 has active energy and no reactive reading, so it is left out, never counted as PF 1
    const kpi = await report(
      'power_factor',
      ['pf1', 'pf2', 'f2'],
      at(14, '00:00'),
      at(16, '00:00'),
    );
    expect(kpi('Average power factor')?.value).toBe('0.753');
    expect(kpi('Lowest period')?.value).toBe('0.600');
    const day1 = await report(
      'power_factor',
      ['pf1', 'pf2', 'f2'],
      at(14, '00:00'),
      at(15, '00:00'),
    );
    expect(day1('Average power factor')?.value).toBe('0.857');
  });

  it('10. CO2: 1,000 kWh at 0.5 kg per kWh = 0.50 tonnes', async () => {
    const kpi = await report('co2', ['co2'], at(10, '00:00'), at(11, '00:00'));
    expect(kpi('Energy basis')?.value).toBe('1,000');
    expect(kpi('Total emissions')).toMatchObject({ value: '0.50', unit: 'tCO2e' });
  });

  it('11. which readings count: the last good one of each minute, 60.5 kWh', async () => {
    const d = await energy('bad', at(10, '00:00'), at(11, '00:00'));
    expect(d.total).toBeCloseTo(60.5, 6);
  });

  it('12. a counter that rolls over: 20 kWh', async () => {
    const d = await energy('roll', at(10, '00:00'), at(11, '00:00'));
    expect(d.total).toBeCloseTo(20, 6);
  });

  it('13. a counter in MWh: 100 to 101 MWh is 1,000 kWh', async () => {
    const d = await energy('mwh', at(10, '00:00'), at(11, '00:00'));
    expect(d.total).toBeCloseTo(1000, 6);
  });

  it('14. a gap over 7 days: 2 kWh in the days, 100 kWh shown apart', async () => {
    const d = await energy('long', at(1, '00:00'), at(12, '00:00'));
    expect(d.total).toBeCloseTo(2, 6);
    expect(d.unallocated).toBeCloseTo(100, 6);
  });

  it('15. shifts and the production day: 480, 960 and 1,440 kWh; the day is 2,880', async () => {
    const shift = async (from: string, to: string) =>
      (await energy('shift', from, to, 'hour')).total as number;
    expect(await shift(at(5, '06:00'), at(5, '14:00'))).toBeCloseTo(480, 6);
    expect(await shift(at(5, '14:00'), at(5, '22:00'))).toBeCloseTo(960, 6);
    expect(await shift(at(5, '22:00'), at(6, '06:00'))).toBeCloseTo(1440, 6);
    const kpi = await report('energy_usage', ['shift'], at(5, '06:00'), at(7, '06:00'));
    expect(kpi('Total energy')?.value).toBe('3,360');
    expect(kpi('Highest day')?.value).toBe('2,880');
    const running = async (now: string) => {
      const q = `${range(at(5, '06:00'), at(7, '06:00'))}&now=${encodeURIComponent(now)}`;
      const r = await get(`/energy/average?siteId=s1&unit=day&deviceId=shift&${q}`);
      return r.running.shift as string;
    };
    expect(await running(at(5, '13:30'))).toBe('A');
    expect(await running(at(5, '14:30'))).toBe('B');
    expect(await running(at(5, '23:00'))).toBe('C');
  });

  it('16. changing demand: the highest is 240 kW, not the average 180, not the instant 300', async () => {
    const r = await cost('n-da', at(18, '00:00'), at(19, '00:00'));
    expect(r.mdiPeakKw).toBe(240);
    // 240 x 1,000 x 1/30
    expect(r.totals.mdi).toBe(8000);
  });

  it('17. two meters that peak at different times: 240 + 180 = 420 kW today', async () => {
    // Today's figure. Owner answer A7 wants 300 (minute by minute); changes with F-2 part 2. Answer 21 (2026-12-24,
    // provisional) says the same for one area. For the whole-site figure da and db then need to be Total meters on a
    // Utility supply. Owner answer 168: the 1,000 fixed share does not belong to an area (changes with F-4).
    const r = await cost('dmd-area', at(18, '00:00'), at(19, '00:00'));
    expect(r).toMatchObject({ offpeakKwh: 600, mdiPeakKw: 420 });
    expect(r.totals).toEqual({ offpeak: 18000, peak: 0, mdi: 14000, fixed: 1000, total: 33000 });
    const kpi = await report('demand_mdi', [], at(18, '00:00'), at(19, '00:00'));
    expect(kpi('Peak demand')?.value).toBe('420.0');
    expect(kpi('Peak vs contract')?.value).toBe('70.0');
  });

  it('18. the 5-minute job reaches back far enough: 60 kWh read 90 to 30 minutes ago', async () => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      // the database's own clock, which the job reads; no fixed date is involved
      await c.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT now() - INTERVAL '90 minutes' + i * INTERVAL '1 minute', t.id, 1000 * i, 0
           FROM generate_series(0, 60) AS i
           JOIN tag t ON t.device_id = 'job' AND t.key = 'e_act_del'`,
      );
      await c.query(`CALL ems_energy_recent_job(0, '{}')`);
      const r = await c.query(
        `SELECT coalesce(sum(e.delta), 0) / 1000 AS kwh
           FROM energy_1m e JOIN tag t ON t.id = e.tag_id
          WHERE t.device_id = 'job'`,
      );
      expect(Number(r.rows[0].kwh)).toBe(60);
    } finally {
      await c.end();
    }
  });

  it('19. two peak windows in one day: 360 kWh peak and 660 kWh off-peak', async () => {
    const r = await cost('n-two', '2027-01-05T00:00:00+05:00', '2027-01-06T00:00:00+05:00');
    expect(r).toMatchObject({ peakKwh: 360, offpeakKwh: 660 });
    expect(r.totals).toMatchObject({ peak: 18000, offpeak: 23100 });
  });

  it('20. November into December: each month has its own MDI, total 652,800', async () => {
    // Shared by days: owner answer 147, "to be checked against a client bill from a month where rates changed"
    const r = await cost('n-months', at(1, '00:00'), '2027-01-01T00:00:00+05:00');
    expect(r).toMatchObject({ offpeakKwh: 480, peakKwh: 0, mdiPeakKw: 300 });
    expect(r.totals).toEqual({
      offpeak: 16800,
      peak: 0,
      mdi: 536000,
      fixed: 100000,
      total: 652800,
    });
  });

  it('21. the new price starts at 00:00 on 21 November: 60 kWh at 30 and 60 kWh at 35', async () => {
    const r = await cost('n-edge', at(20, '00:00'), at(22, '00:00'));
    expect(r).toMatchObject({ offpeakKwh: 120, peakKwh: 0 });
    expect(r.totals.offpeak).toBe(3900);
  });
});
