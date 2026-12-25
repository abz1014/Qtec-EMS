import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  CSRF_HEADER,
  CSRF_VALUE,
  SESSION_COOKIE,
  rebucketManyToProductionDays,
  type CalendarRule,
  type NodeEnergy,
  type PeriodCut,
} from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/**
 * F-1 follow-up: `GET /energy/nodes?grain=day&dayCut=production`. A production day must equal the sum of its stored
 * hours for every meter, so every case is compared with the same window read at grain=hour and added up per
 * production day.
 *
 * Meters count 60 Wh a minute. Site s1 (Asia/Karachi) starts its day at 06:00, at 07:00 from 10 Nov and at 06:00
 * again from 15 Nov: the day of 9 Nov has 25 hours and the day of 14 Nov 23. Site s2 (Europe/London) has the 25 h day
 * of a clock change.
 *
 *  d-full  every minute 1 to 20 Nov
 *  d-gap   a 2 h hole on 4 Nov (the counter kept counting: estimated energy)
 *  d-ret   retired at 12 Nov 12:00
 *  d-un    silent for more than 7 days (that energy stays unallocated)
 *  d-lon   site s2, 24 to 28 Oct
 *  d-step  120 Wh a minute from Mon 3 Nov 10:00 (for sums worked by hand)
 */
describe('Energy per production day on PostgreSQL', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let pg: Client;
  let token = '';

  const shifts = (at: string) => [{ name: 'A', start: at, lengthMinutes: 1440 }];
  const rule = (effectiveFrom: string | null, at: string): CalendarRule => ({
    effectiveFrom,
    dayStart: at,
    shifts: shifts(at),
  });
  const KARACHI: PeriodCut = {
    timeZone: 'Asia/Karachi',
    rules: [rule(null, '06:00'), rule('2025-11-10', '07:00'), rule('2025-11-15', '06:00')],
  };
  const LONDON: PeriodCut = { timeZone: 'Europe/London', rules: [rule(null, '06:00')] };

  const T = (d: string, hhmm = '00:00') => `2025-11-${d}T${hhmm}:00+05:00`;

  const readings = (dev: string, start: string, count: number, base: number) =>
    `INSERT INTO counter_reading (time, tag_id, value, quality)
     SELECT TIMESTAMPTZ '${start}' + i * INTERVAL '1 minute', t.id, ${base} + 60 * i, 0
       FROM generate_series(0, ${count - 1}) AS i
       JOIN tag t ON t.device_id = '${dev}' AND t.key = 'e_act_del'`;

  const refresh = async () => {
    for (const cagg of ['energy_1h', 'energy_1d']) {
      await pg.query(
        `CALL refresh_continuous_aggregate('${cagg}', '2025-10-01T00:00:00Z'::timestamptz, '2025-12-15T00:00:00Z'::timestamptz)`,
      );
    }
  };

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    pg = new Client({ connectionString: fixture.dsn });
    await pg.connect();
    await pg.query(
      `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    await pg.query(
      `INSERT INTO site (id, name, timezone) VALUES ('s2', 'London site', 'Europe/London')`,
    );
    const devices: [string, string][] = [
      ['d-full', 's1'],
      ['d-gap', 's1'],
      ['d-ret', 's1'],
      ['d-un', 's1'],
      ['d-lon', 's2'],
      ['d-step', 's1'],
    ];
    for (const [k, [id, site]] of devices.entries()) {
      await pg.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ($1, $2, $1, 'generic', $3, 'tcp1', true)`,
        [id, site, 90 + k],
      );
      await pg.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ($1, 'e_act_del', 'Wh', true)`,
        [id],
      );
    }
    for (const r of KARACHI.rules) {
      await pg.query(
        `INSERT INTO app.production_calendar_rule
           (id, site_id, effective_from, day_start, shifts, created_at, updated_at)
         VALUES (gen_random_uuid(), 's1', $1, $2, $3::jsonb, now(), now())`,
        [r.effectiveFrom, r.dayStart, JSON.stringify(r.shifts)],
      );
    }
    for (const sql of [
      readings('d-full', T('01'), 20 * 1440, 1_000_000),
      readings('d-gap', T('01'), 3 * 1440 + 600, 2_000_000),
      readings('d-gap', T('04', '12:00'), 16 * 1440, 2_000_000 + 60 * (3 * 1440 + 720)),
      readings('d-ret', T('01'), 20 * 1440, 3_000_000),
      readings('d-un', T('01'), 2 * 1440, 4_000_000),
      readings('d-un', T('12'), 9 * 1440, 4_000_000 + 60 * 11 * 1440),
      readings('d-lon', '2025-10-24T00:00:00+00:00', 5 * 1440, 5_000_000),
      readings('d-step', T('01'), 2 * 1440 + 600, 6_000_000),
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT TIMESTAMPTZ '${T('03', '10:00')}' + i * INTERVAL '1 minute', t.id,
              ${6_000_000 + 60 * (2 * 1440 + 600)} + 120 * i, 0
         FROM generate_series(0, ${17 * 1440 - 1}) AS i
         JOIN tag t ON t.device_id = 'd-step' AND t.key = 'e_act_del'`,
    ]) {
      await pg.query(sql);
    }
    await pg.query(`UPDATE device SET enabled = false WHERE id = 'd-ret'`);
    await pg.query(
      `INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('d-ret', '${T('12', '12:00')}')`,
    );
    await pg.query(
      `UPDATE ems_gap_spread_setting SET enabled = true, effective_from = '2000-01-01+00'`,
    );
    await pg.query(
      `SELECT ems_compute_energy('2025-10-01T00:00:00Z'::timestamptz, '2025-12-01T00:00:00Z'::timestamptz)`,
    );
    await refresh();

    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'on',
      liveUrl: undefined,
      weatherEnabled: false,
      alarmEvalMs: 0,
    });
    const users = app.get(UserRepository);
    const sessions = app.get(SessionRepository);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const u = await users.create({
      username: 'days-admin',
      displayName: 'days-admin',
      role: 'admin',
      passwordHash: '!',
    });
    token = randomBytes(32).toString('base64url');
    await sessions.create({
      tokenHash: hashToken(token),
      userId: u.id,
      expiresAt: new Date(Date.now() + 3_600_000),
      ip: null,
      userAgent: null,
    });
  }, 180_000);

  afterAll(async () => {
    await pg?.end();
    await app?.close();
    await fixture?.drop();
  });

  const get = (params: Record<string, string>) =>
    app.inject({
      method: 'GET',
      url: `/api/v1/energy/nodes?${new URLSearchParams(params)}`,
      headers: { [CSRF_HEADER]: CSRF_VALUE, cookie: `${SESSION_COOKIE}=${token}` },
    });

  const read = async (params: Record<string, string>): Promise<NodeEnergy> => {
    const res = await get(params);
    expect([res.statusCode, res.statusCode === 200 ? '' : res.body]).toEqual([200, '']);
    return res.json();
  };

  /** The days answer of one meter against its own hours added up per production day. Returns the days. */
  async function sameAsHours(id: string, cut: PeriodCut, from: string, to: string) {
    const base = { deviceId: id, from, to };
    const hours = await read({ ...base, grain: 'hour' });
    const days = await read({ ...base, grain: 'day', dayCut: 'production' });
    const want = rebucketManyToProductionDays([hours.devices[0]!.series], cut)[0]!;
    const got = days.devices[0]!;
    const comparable = (b: (typeof want)[number]) => ({
      ...b,
      energy: b.energy === null ? null : Number(b.energy),
      energyKwh: b.energyKwh === undefined ? undefined : Math.round(b.energyKwh * 1e6) / 1e6,
    });
    expect(got.series.map(comparable)).toEqual(want.map(comparable));
    expect(got.total).toBe(hours.devices[0]!.total);
    expect(got.complete).toBe(hours.devices[0]!.complete);
    expect(got.unallocated).toBe(hours.devices[0]!.unallocated);
    expect(got.countedUntil).toBe(hours.devices[0]!.countedUntil);
    expect(days.grain).toBe('day');
    return got;
  }

  const FROM = T('01', '06:00');
  const TO = T('19', '06:00');
  const at = (series: NodeEnergy['devices'][number]['series'], start: string) =>
    series.find((b) => b.ts === new Date(start).toISOString())!;

  it('equals the hours for every meter, with the 25 h and 23 h days of a dated day start', async () => {
    const full = await sameAsHours('d-full', KARACHI, FROM, TO);
    for (const id of ['d-gap', 'd-ret', 'd-un']) await sameAsHours(id, KARACHI, FROM, TO);
    expect(at(full.series, T('09', '06:00'))).toMatchObject({
      expectedMinutes: 1500,
      energyKwh: 90,
      complete: true,
    });
    expect(at(full.series, T('14', '07:00'))).toMatchObject({
      expectedMinutes: 1380,
      energyKwh: 82.8,
      complete: true,
    });
    expect(at(full.series, T('10', '07:00'))).toMatchObject({ expectedMinutes: 1440 });
  });

  it('matches sums worked by hand across a day, a week and an offline meter', async () => {
    const days = (deviceId: string, from: string, to: string) =>
      read({ deviceId, from, to, grain: 'day', dayCut: 'production' });
    // across 06:00: Sunday is 24 h x 3.6 kWh; Monday is 4 h x 3.6 + 20 h x 7.2 (cut at midnight: 136.8)
    const two = (await days('d-step', T('02', '06:00'), T('04', '06:00'))).devices[0]!;
    expect(two.series.map((b) => b.energyKwh)).toEqual([86.4, 158.4]);
    expect(two.total).toBe(244.8);
    // Monday 3 Nov 06:00 to Monday 10 Nov 07:00 (the day start moves): 158.4 + 5 x 172.8 + 25 h x 7.2
    const week = (await days('d-step', T('03', '06:00'), T('10', '07:00'))).devices[0]!;
    expect(week.series.map((b) => b.energyKwh)).toEqual([
      158.4, 172.8, 172.8, 172.8, 172.8, 172.8, 180,
    ]);
    expect(week.total).toBe(1202.4);
    // offline for 2 h: the counter kept counting, so the day is still 86.4, marked as estimated
    const short = (await days('d-gap', T('04', '06:00'), T('05', '06:00'))).devices[0]!;
    expect(short.series.map((b) => b.energyKwh)).toEqual([86.4]);
    // offline from 3 to 12 Nov: no figure for a day inside (never 0); those 9 days are unallocated
    const long = (await days('d-un', T('02', '06:00'), T('13', '06:00'))).devices[0]!;
    expect(
      long.series.find((b) => b.ts === new Date(T('05', '06:00')).toISOString())?.energyKwh,
    ).toBeUndefined();
    // the last reading before the silence is 23:59 on 2 Nov: 9 days and 1 minute x 60 Wh
    expect(long.unallocated).toBe(777.66);
  });

  it('a day equals the sum of the stored hourly rows', async () => {
    const days = await read({
      deviceId: 'd-full',
      from: FROM,
      to: TO,
      grain: 'day',
      dayCut: 'production',
    });
    const stored = await pg.query<{ kwh: string }>(
      `SELECT sum(energy) / 1000 AS kwh FROM energy_1h h JOIN tag t ON t.id = h.tag_id
        WHERE t.device_id = 'd-full' AND h.bucket >= $1 AND h.bucket < $2`,
      [T('09', '06:00'), T('10', '07:00')],
    );
    expect(at(days.devices[0]!.series, T('09', '06:00')).energyKwh).toBe(
      Number(stored.rows[0]!.kwh),
    );
  });

  it('keeps estimated, unallocated and retired energy as the hours have them', async () => {
    const gap = await sameAsHours('d-gap', KARACHI, FROM, TO);
    expect(at(gap.series, T('04', '06:00')).nGap).toBeGreaterThan(0);
    const un = await sameAsHours('d-un', KARACHI, FROM, TO);
    expect(un.unallocated).toBeGreaterThan(0);
    const ret = await sameAsHours('d-ret', KARACHI, FROM, TO);
    expect(ret.countedUntil).toBe(new Date(T('12', '12:00')).toISOString());
    expect(ret.series.at(-1)!.ts).toBe(new Date(T('12', '07:00')).toISOString());
    expect(ret.series.at(-1)!.complete).toBe(false);
  });

  it('cuts each meter by the calendar and time zone of its own site (a clock-change day)', async () => {
    const from = '2025-10-24T06:00:00+01:00';
    const to = '2025-10-28T06:00:00+00:00';
    const lon = await sameAsHours('d-lon', LONDON, from, to);
    expect(at(lon.series, '2025-10-25T06:00:00+01:00')).toMatchObject({
      expectedMinutes: 1500,
      energyKwh: 90,
      complete: true,
    });
    const both = await read({
      deviceId: 'd-lon,d-full',
      from: T('02', '06:00'),
      to: T('04', '06:00'),
      grain: 'day',
      dayCut: 'production',
    });
    expect(both.devices.find((d) => d.deviceId === 'd-full')!.series.map((b) => b.ts)).toEqual(
      [T('02', '06:00'), T('03', '06:00')].map((t) => new Date(t).toISOString()),
    );
  });

  it('a window that ends inside a day gives that day as not complete', async () => {
    const got = await sameAsHours('d-full', KARACHI, FROM, T('03', '10:00'));
    expect(got.series.at(-1)).toMatchObject({ expectedMinutes: 240, complete: false });
    expect(got.complete).toBe(true);
  });

  it('a recount of a past day and late data change the day with its hours', async () => {
    const before = await sameAsHours('d-gap', KARACHI, FROM, TO);
    // late data: the silent 2 h of 4 Nov arrive
    await pg.query(readings('d-gap', T('04', '10:00'), 120, 2_000_000 + 60 * (3 * 1440 + 600)));
    await pg.query(
      `CALL ems_recompute_energy_range('${T('04')}'::timestamptz, '${T('05')}'::timestamptz)`,
    );
    await refresh();
    const late = await sameAsHours('d-gap', KARACHI, FROM, TO);
    expect(at(before.series, T('04', '06:00')).nGap).toBeGreaterThan(0);
    expect(at(late.series, T('04', '06:00')).nGap).toBe(0);
    expect(at(late.series, T('04', '06:00')).complete).toBe(true);
    expect(late.total).toBe(before.total);
    // a correction of a stored reading, then a recount of that day
    await pg.query(
      `UPDATE counter_reading SET value = value + 500000 WHERE time >= '${T('19', '00:00')}'
          AND tag_id = (SELECT id FROM tag WHERE device_id = 'd-full')`,
    );
    const old = await sameAsHours('d-full', KARACHI, FROM, T('20', '06:00'));
    await pg.query(
      `CALL ems_recompute_energy_range('${T('18')}'::timestamptz, '${T('20')}'::timestamptz)`,
    );
    await refresh();
    const recounted = await sameAsHours('d-full', KARACHI, FROM, T('20', '06:00'));
    expect(recounted.total).toBe(old.total! + 500);
  });

  it('leaves the midnight day buckets as they were', async () => {
    const d = await read({ deviceId: 'd-full', from: T('02'), to: T('05'), grain: 'day' });
    expect(d.devices[0]!.series.map((b) => [b.ts, b.energyKwh])).toEqual(
      ['02', '03', '04'].map((day) => [new Date(T(day)).toISOString(), 86.4]),
    );
  });

  it('takes 62 days and refuses an hour more, a cut without day grain and an empty cut', async () => {
    const q = { deviceId: 'd-full', from: FROM, to: TO, dayCut: 'production' };
    expect((await get({ ...q, grain: 'hour' })).statusCode).toBe(400);
    // 1 Sep 06:00 to 2 Nov 06:00 is 62 days
    const long = { ...q, grain: 'day', from: '2025-09-01T06:00:00+05:00' };
    expect((await get({ ...long, to: T('02', '06:00') })).statusCode).toBe(200);
    expect((await get({ ...long, to: T('02', '07:00') })).statusCode).toBe(400);
    expect((await get({ ...q, grain: 'day', dayCut: '' })).statusCode).toBe(400);
  });

  it('refuses a day that starts on a half hour', async () => {
    await pg.query(
      `UPDATE app.production_calendar_rule SET day_start = '06:30', shifts = $1::jsonb
        WHERE site_id = 's1' AND effective_from = '2025-11-15'`,
      [JSON.stringify(shifts('06:30'))],
    );
    // the service reuses a site's calendar for half a minute; a new application instance reads it again
    await app.close();
    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'on',
      liveUrl: undefined,
      weatherEnabled: false,
      alarmEvalMs: 0,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const res = await get({
      deviceId: 'd-full',
      from: FROM,
      to: TO,
      grain: 'day',
      dayCut: 'production',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain('whole hour');
  });
});
