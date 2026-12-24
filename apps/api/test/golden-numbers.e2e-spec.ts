import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/*
 * Golden numbers (plan item E-1): the figures a client compares with the bill, on a real database. Every expected
 * value is worked out by hand in docs/ops/golden-numbers.md, under the same example number as the test. Never
 * change an expected value to what the program prints: redo the hand calculation first.
 *
 * All times are Pakistan time (+05:00), November 2026. The clock is pinned, so today's date never matters.
 */
const NOW = new Date('2026-12-15T12:00:00+05:00');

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
      /** The meter's own demand reading, constant at `kw` for one hour. */
      const demand = (dev: string, from: string, kw: number) =>
        c.query(
          `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
           SELECT $1::timestamptz + i * INTERVAL '1 minute', t.id, $2, $2, $2, 6, 6, 0
             FROM generate_series(0, 59) AS i
             JOIN tag t ON t.device_id = $3 AND t.key = 'p_dmd_present'`,
          [from, kw, dev],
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
      // 7: incomer 100 kWh, feeders 60 and 30 kWh, over the same 100 minutes
      await run('inc', at(10, '10:00'), 100, 0, 1000);
      await run('f1', at(10, '10:00'), 100, 0, 600);
      await run('f2', at(10, '10:00'), 100, 0, 300);
      // 8: one whole production day (06:00 to 06:00) and half of the next, 1 kWh a minute
      await run('avg', at(3, '06:00'), 1440 + 720, 0, 1000);
      // 9: one hour; pf1 4 kWh and 3 kvarh a minute, pf2 1 kWh a minute and no reactive energy
      await run('pf1', at(14, '10:00'), 60, 0, 4000);
      await run('pf1', at(14, '10:00'), 60, 0, 3000, 'e_react_del');
      await run('pf2', at(14, '10:00'), 60, 0, 1000);
      await run('pf2', at(14, '10:00'), 60, 0, 0, 'e_react_del');
      // 10: 10 kWh a minute for 100 minutes
      await run('co2', at(10, '10:00'), 100, 0, 10_000);

      // the gap rule starts at the migration's own time; this data may be older, so move it back
      await c.query(
        `UPDATE ems_gap_spread_setting SET enabled = true, effective_from = '2000-01-01+00'`,
      );
      await c.query(`SELECT ems_compute_energy($1, $2)`, [
        '2026-11-01T00:00:00Z',
        '2026-11-25T00:00:00Z',
      ]);
      for (const cagg of ['energy_1h', 'energy_1d']) {
        await c.query(
          `CALL refresh_continuous_aggregate('${cagg}', '2026-10-01T00:00:00Z'::timestamptz, '2026-12-10T00:00:00Z'::timestamptz)`,
        );
      }
      // 5: retired at the start of 11 November
      await c.query(`UPDATE device SET enabled = false WHERE id = 'retired'`);
      await c.query(
        `INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('retired', $1)`,
        [at(11, '00:00')],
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
          ...['flat', 'tou', 'gap', 'reset', 'rate', 'avg', 'pf1', 'pf2', 'co2'].map((id) =>
            meter(id),
          ),
          node('ret-area', 'plant', 'area'),
          meter('live', 'ret-area'),
          meter('retired', 'ret-area'),
          node('bal-area', 'plant', 'area'),
          meter('inc', 'bal-area', { isTotal: true }),
          meter('f1', 'bal-area'),
          meter('f2', 'bal-area'),
        ],
      },
      { 'if-match': '0' },
    );
    await send('POST', '/cost/tariff/versions', { tariff: RATES_A });
    await send('POST', '/cost/tariff/versions', { tariff: RATES_B, effectiveFrom: '2026-11-21' });
    await send('PUT', '/settings/site/s1', { emissionFactorKgPerKwh: 0.5 });
  }, 180_000);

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
    // total = energy 13,200 + one day of the fixed charge 1,000
    expect(r.totals).toMatchObject({ peak: 9600, offpeak: 3600, fixed: 1000, total: 14200 });
  });

  it('3. a gap across the peak start: 120 kWh split 60 off-peak and 60 peak, total 5,200', async () => {
    const r = await cost('n-gap', at(13, '00:00'), at(14, '00:00'));
    expect(r).toMatchObject({ peakKwh: 60, offpeakKwh: 60 });
    // total = energy 4,200 + one day of the fixed charge 1,000
    expect(r.totals).toMatchObject({ peak: 2400, offpeak: 1800, fixed: 1000, total: 5200 });
  });

  it('4. a counter reset: 59 kWh, the minute of the reset is not counted', async () => {
    const d = await energy('reset', at(10, '00:00'), at(11, '00:00'));
    expect(d.total).toBeCloseTo(59, 6);
    expect(d.series[0]).toMatchObject({ nReset: 1, complete: false });
  });

  it('5. a retired meter counts only before its retirement date: 180 kWh', async () => {
    const r = await get(
      `/energy/nodes?tagKey=e_act_del&grain=day&${range(at(10, '00:00'), at(12, '00:00'))}`,
    );
    const area = r.nodes.find((n: { nodeId: string }) => n.nodeId === 'ret-area');
    expect(area.total).toBeCloseTo(180, 6);
  });

  it('6. a rate change: fixed charge and MDI are shared by days, one MDI for the month', async () => {
    const r = await cost('n-rate', at(1, '00:00'), '2026-12-01T00:00:00+05:00');
    expect(r).toMatchObject({ offpeakKwh: 360, peakKwh: 0, mdiPeakKw: 240 });
    expect(r.totals).toEqual({
      offpeak: 12000,
      peak: 0,
      mdi: 256000,
      fixed: 40000,
      total: 308000,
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
  });

  it('8. average per day: 2,160 kWh over 1.5 days with data = 1,440 per day', async () => {
    const kpi = await report('energy_usage', ['avg'], at(3, '06:00'), at(5, '06:00'));
    expect(kpi('Total energy')?.value).toBe('2,160');
    expect(kpi('Average per production day')).toMatchObject({
      value: '1,440',
      note: 'data for 1.5 of 2 production days',
    });
  });

  it('9. power factor: the energies of two meters are added first, 0.857', async () => {
    const kpi = await report('power_factor', ['pf1', 'pf2'], at(14, '00:00'), at(15, '00:00'));
    expect(kpi('Average power factor')?.value).toBe('0.857');
  });

  it('10. CO2: 1,000 kWh at 0.5 kg per kWh = 0.50 tonnes', async () => {
    const kpi = await report('co2', ['co2'], at(10, '00:00'), at(11, '00:00'));
    expect(kpi('Energy basis')?.value).toBe('1,000');
    expect(kpi('Total emissions')).toMatchObject({ value: '0.50', unit: 'tCO2e' });
  });
});
