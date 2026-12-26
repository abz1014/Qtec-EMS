import { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { HeldEnergyPage } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';
import { setRates, type Send } from './tariff-save';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/**
 * What the screens say of a held reading from outside a meter's time at its place (F-11, R5-5): "Accepting it changes
 * no total of the place." Held here over cost, the tariff check and a server-made report (R5-4): accepting such a
 * reading changes none of their figures, rejecting one close to the change can. PM-07 (`a`) is at the place up to the change, PM-31 (`b`) from it;
 * both send all the time, 1 kWh a minute, and each has one jump of 6,030 kWh over 30 minutes outside its own time.
 */
describe('held readings outside a replaced meter time: the figures of the place', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let db: Client;
  const tags = new Map<string, number>();

  const MIN = 60_000;
  const CHANGE = Date.parse('2026-11-10T07:00:00Z');
  const iso = (ms: number) => new Date(ms).toISOString();
  const DAY = 'from=2026-11-10T00%3A00%3A00%2B05%3A00&to=2026-11-11T00%3A00%3A00%2B05%3A00';
  const TARIFF = {
    schemaVersion: 1,
    currency: 'PKR',
    peakWindows: [{ startHour: 18, endHour: 22 }],
    peakRatePerKwh: 50,
    offPeakRatePerKwh: 20,
    mdiRatePerKw: 1000,
    fixedChargePerMonth: 0,
  };

  const start = async () => {
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  };

  const send: Send = async (method, url, body) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      ...(body ? { payload: body as object } : {}),
    });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };

  const refresh = async () => {
    for (const cagg of ['energy_1h', 'energy_1d'])
      await db.query(`CALL refresh_continuous_aggregate('${cagg}', NULL, NULL)`);
  };

  /** Readings every minute, `rate` 1 kWh; the jump's 30 minutes have no reading and add 6,030 kWh. */
  const readings = (meter: string, jumpFrom: number) =>
    db.query(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT x, $1, extract(epoch FROM x - $2::timestamptz) / 60
                     + CASE WHEN x > $4::timestamptz THEN 6000 ELSE 0 END, 0
         FROM generate_series($2::timestamptz, $3::timestamptz, INTERVAL '1 minute') AS x
        WHERE x <= $4::timestamptz OR x >= $4::timestamptz + INTERVAL '30 minutes'`,
      [tags.get(meter), iso(CHANGE - 600 * MIN), iso(CHANGE + 600 * MIN), iso(jumpFrom)],
    );

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    await db.query(
      `SELECT alter_job(job_id, next_start => now() + interval '1 day')
         FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    for (const [unit, id] of [
      [1, 'a'],
      [2, 'b'],
    ] as const) {
      await db.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ($1, 's1', $1, 'generic', $2, 'tcp1', true)`,
        [id, unit],
      );
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ($1, 'e_act_del', 'kWh', true)
         RETURNING id`,
        [id],
      );
      tags.set(id, rows[0]!.id);
    }
    await db.query(`UPDATE energy_guard_setting SET effective_from = '2000-01-01+00'`);
    await db.query(`UPDATE ems_gap_spread_setting SET effective_from = '2000-01-01+00'`);
    await readings('a', CHANGE + 60 * MIN); // after it left
    await readings('b', CHANGE - 120 * MIN); // before it took over
    await db.query(
      `SELECT ems_compute_energy('2026-11-09T00:00:00Z'::timestamptz, '2026-11-12T00:00:00Z'::timestamptz)`,
    );
    await refresh();
    const node = (id: string, parent: string | null, kind: string, meter: string | null = null) =>
      db.query(
        `INSERT INTO app.hierarchy_node (site_id, id, parent_id, kind, name, device_id, is_total, path, depth)
         VALUES ('s1', $1, $2, $3, $1, $4, $5, $6, $7)`,
        [id, parent, kind, meter, id === 'incomer', `/s1/${parent ?? ''}/${id}/`, parent ? 2 : 0],
      );
    await node('root', null, 'site');
    await node('main', 'root', 'area');
    await node('incomer', 'main', 'meter', 'b');
    await db.query(
      `INSERT INTO app.meter_replacement (id, site_id, node_id, old_device_id, new_device_id, old_end_at, new_start_at)
       VALUES (gen_random_uuid(), 's1', 'incomer', 'a', 'b', $1, $1)`,
      [iso(CHANGE)],
    );
    await db.query(`UPDATE device SET enabled = false WHERE id = 'a'`);
    await db.query(`INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('a', $1)`, [
      iso(CHANGE),
    ]);
    await start();
    await setRates(send, TARIFF);
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    await db?.end();
    await fixture?.drop();
  });

  const get = async (url: string) => {
    const res = await send('GET', url);
    expect([url, res.status]).toEqual([url, 200]);
    return res.body;
  };
  const kwhStored = async () =>
    Number(
      (await db.query<{ n: string }>('SELECT coalesce(sum(delta), 0) AS n FROM energy_1m')).rows[0]!
        .n,
    );

  /** The three figures the screens' text is about. */
  const figures = async () => {
    const cost = await get(`/cost?${DAY}`);
    const tariff = await send('POST', '/cost/tariff/versions/preview', {
      action: 'create',
      effectiveFrom: '2026-11-01',
      tariff: { ...TARIFF, offPeakRatePerKwh: 30 },
    });
    expect(tariff.status).toBe(200);
    const report = await send('POST', '/reports/preview', {
      template: 'energy_usage',
      period: 'custom',
      from: '2026-11-10T00:00:00+05:00',
      to: '2026-11-11T00:00:00+05:00',
      rollup: 'day',
      sources: [],
    });
    expect([200, 201]).toContain(report.status);
    const model = report.body.model ?? report.body;
    return {
      cost: cost.offpeakKwh + cost.peakKwh,
      tariffCheck: tariff.body.months,
      report: model.kpis.find((k: { label: string }) => k.label === 'Total energy').value,
    };
  };

  it('accepting a reading from outside a meter time changes no figure of the place', async () => {
    const held = async () =>
      (await get('/energy-guard/held?pageSize=50')) as unknown as HeldEnergyPage;
    const { items } = await held();
    expect(items.map((h) => [h.deviceId, h.place!.deviceId]).sort()).toEqual([
      ['a', null],
      ['b', null],
    ]);
    const before = await figures();
    const stored = await kwhStored();

    for (const item of items) {
      const res = await send('POST', `/energy-guard/held/${item.id}/review`, {
        decision: 'accept',
        note: 'checked',
        previousValue: item.previous.value,
        currentValue: item.current.value,
      });
      expect(res.status).toBe(200);
    }
    await db.query(`CALL ems_late_data_job(0, '{}'::jsonb)`);
    await refresh();
    // the energy is stored for the meters: both jumps are counted now
    expect((await kwhStored()) - stored).toBe(12_060);
    expect((await held()).total).toBe(0);

    // a new process, so that nothing read before the decision is answered again
    await app.close();
    await start();
    expect(await figures()).toEqual(before);
  });

  // by hand: rejected, the 60 kWh from 40 minutes before to 20 minutes after the change are spread over those
  // 60 minutes, and the 20 after the change are the place's
  it('rejecting a reading from before the change can move a total of the place', async () => {
    const [from, spike, to] = [CHANGE - 40 * MIN, CHANGE - 10 * MIN, CHANGE + 20 * MIN].map(iso);
    const tag = tags.get('b');
    // one spike at 10 minutes before the change, and no other reading from 40 before it to 20 after it
    await db.query(`DELETE FROM counter_reading WHERE tag_id = $1 AND time > $2 AND time < $3`, [
      tag,
      from,
      to,
    ]);
    await db.query(`DELETE FROM energy_1m WHERE tag_id = $1 AND bucket > $2 AND bucket < $3`, [
      tag,
      from,
      to,
    ]);
    await db.query(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT $2, tag_id, value + 5030, 0 FROM counter_reading WHERE tag_id = $1 AND time = $3`,
      [tag, spike, from],
    );
    await db.query(
      `SELECT ems_compute_energy('2026-11-09T00:00:00Z'::timestamptz, '2026-11-12T00:00:00Z'::timestamptz)`,
    );
    await refresh();
    await app.close();
    await start();

    const { items } = (await get('/energy-guard/held?pageSize=50')) as unknown as HeldEnergyPage;
    expect(items.map((h) => [h.deviceId, h.place!.deviceId])).toEqual([['b', null]]);
    const before = await figures();
    const res = await send('POST', `/energy-guard/held/${items[0]!.id}/review`, {
      decision: 'reject',
      wrongReading: 'current',
      note: 'checked',
      previousValue: items[0]!.previous.value,
      currentValue: items[0]!.current.value,
    });
    expect(res.status).toBe(200);
    await db.query(`CALL ems_late_data_job(0, '{}'::jsonb)`);
    await refresh();
    await app.close();
    await start();
    const after = await figures();
    expect(after.cost - before.cost).toBeCloseTo(20, 3);
  });
});
