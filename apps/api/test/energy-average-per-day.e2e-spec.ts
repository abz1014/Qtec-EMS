import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/**
 * B-1: Energy Usage average on the real database. Every meter counts 60 Wh a minute (86.4 kWh a day) while it
 * reads. A gap interval (the first reading after silence) carries the whole gap's energy and minutes, so gap time
 * counts as covered, like its energy (OD-03). All hand figures below follow from "a reading every minute".
 *
 *  d-part   readings 00:00 to 11:59 on 3 Nov only. 719 one-minute steps = 719 min = 11.98 h = 0.4993 day
 *           ("0.5 of 30 days"); 719 x 60 Wh = 43.14 kWh; 43.14 / 0.4993 = 86.4 per day.
 *  d-night  readings 06:00 to 17:59 on 10 and 11 Nov, none overnight, the counter flat overnight (0 Wh). Steps:
 *           719 + overnight gap 721 (17:59 to 06:00) + 719 = 2,159 min = 1.4993 days ("1.5 of 30 days");
 *           energy 2 x 719 x 60 = 86.28 kWh; 86.28 / 1.4993 = 57.5 per day.
 *  d-miss   a full day on 15 Nov and one on 18 Nov, no readings between. The first reading on the 18th makes a gap
 *           interval from 23:59 on the 15th, 2,881 min (the whole silent time) that counts as covered, with the
 *           counter's rise as its energy: 1,439 + 2,881 + 1,439 = 5,759 min = 3.9993 days ("4 of 30 days");
 *           energy 5,759 x 60 = 345.54 kWh; 345.54 / 3.9993 = 86.4 per day.
 *  d-h1/h2  one meter reads the first half of 20 Nov (00:00 to 11:59), the other the second half (12:00 to 23:59):
 *           719 + 719 = 1,438 min of different hours = 0.9986 day ("1 of 30 days"), energy 86.28 kWh, 86.4 per day;
 *           the largest-meter rule would give half a day.
 * Hour, day and month reports of the same period must show the same days (hours / 24).
 */
describe('Energy Usage average on PostgreSQL (B-1)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let token = '';
  const CSRF = { [CSRF_HEADER]: CSRF_VALUE };
  const METERS = ['d-part', 'd-night', 'd-miss', 'd-h1', 'd-h2', 'd-none'];

  /** `count` one-minute readings from `start` (site time), the counter rising 60 Wh a minute from `base`. */
  const readings = (dev: string, start: string, count: number, base: number): string =>
    `INSERT INTO counter_reading (time, tag_id, value, quality)
     SELECT TIMESTAMPTZ '${start}' + i * INTERVAL '1 minute', t.id, ${base} + 60 * i, 0
       FROM generate_series(0, ${count - 1}) AS i
       JOIN tag t ON t.device_id = '${dev}' AND t.key = 'e_act_del'`;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    const pg = new Client({ connectionString: fixture.dsn });
    await pg.connect();
    try {
      await pg.query(
        `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
      );
      for (const [k, id] of METERS.entries()) {
        await pg.query(
          `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
           VALUES ($1, 's1', $1, 'generic', $2, 'tcp1', true)`,
          [id, 90 + k],
        );
        await pg.query(
          `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ($1, 'e_act_del', 'Wh', true)`,
          [id],
        );
      }
      const T = (d: string, hhmm: string) => `2026-11-${d}T${hhmm}:00+05:00`;
      const q = [
        readings('d-part', T('03', '00:00'), 720, 1_000_000),
        readings('d-night', T('10', '06:00'), 720, 2_000_000),
        // the counter stays flat overnight: the first reading of the 11th equals the last of the 10th
        readings('d-night', T('11', '06:00'), 720, 2_000_000 + 60 * 719),
        readings('d-miss', T('15', '00:00'), 1440, 3_000_000),
        // the counter keeps rising through the three silent days (60 Wh a minute for 4,320 minutes)
        readings('d-miss', T('18', '00:00'), 1440, 3_000_000 + 60 * 4320),
        readings('d-h1', T('20', '00:00'), 720, 4_000_000),
        readings('d-h2', T('20', '12:00'), 720, 5_000_000),
      ];
      for (const sql of q) await pg.query(sql);
      await pg.query(
        `SELECT ems_compute_energy('2026-10-30T00:00:00Z'::timestamptz, '2026-12-02T00:00:00Z'::timestamptz)`,
      );
      for (const cagg of ['energy_1h', 'energy_1d']) {
        await pg.query(
          `CALL refresh_continuous_aggregate('${cagg}', '2026-10-01T00:00:00Z'::timestamptz, '2026-12-15T00:00:00Z'::timestamptz)`,
        );
      }
    } finally {
      await pg.end();
    }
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
      username: 'avg-admin',
      displayName: 'avg-admin',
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
    const headers = { ...CSRF, cookie: `${SESSION_COOKIE}=${token}` };
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/hierarchy?siteId=s1', headers })).statusCode,
    ).toBe(200);
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/hierarchy',
      headers: { ...headers, 'if-match': '0', 'content-type': 'application/json' },
      payload: JSON.stringify({
        siteId: 's1',
        nodes: [
          { id: 'plant', parentId: null, kind: 'site', name: 'Plant' },
          ...METERS.map((id) => ({
            id: `n-${id}`,
            parentId: 'plant',
            kind: 'meter',
            name: id,
            deviceId: id,
          })),
        ],
      }),
    });
    if (put.statusCode !== 200) throw new Error(put.body);
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  type Kpis = { kpis: { label: string; value: string; note?: string }[] };
  const preview = async (devices: string[], rollup: string, from: string, to: string) => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/reports/preview',
      headers: {
        ...CSRF,
        cookie: `${SESSION_COOKIE}=${token}`,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({
        template: 'energy_usage',
        sources: devices.map((id) => ({ kind: 'device', id })),
        period: 'custom',
        from,
        to,
        rollup,
      }),
    });
    expect(res.statusCode).toBe(200);
    return res.json() as Kpis;
  };
  const kpi = (m: Kpis, start: string) => m.kpis.find((k) => k.label.startsWith(start))!;
  /** "data for 0.5 of 4 days" -> [0.5, 4] */
  const nums = (note: string) => [...note.matchAll(/[\d.]+/g)].map((x) => Number(x[0]));

  const CASES: [
    name: string,
    devices: string[],
    from: string,
    to: string,
    days: string,
    perDay: string,
  ][] = [
    // name, meters, a short window around the data, days shown at day grain, kWh per day
    [
      'a part day (12 h)',
      ['d-part'],
      '2026-11-02T00:00:00+05:00',
      '2026-11-05T00:00:00+05:00',
      '0.5',
      '86',
    ],
    [
      '06-18 with no readings overnight, counter flat',
      ['d-night'],
      '2026-11-10T00:00:00+05:00',
      '2026-11-13T00:00:00+05:00',
      '1.5',
      '58',
    ],
    [
      'a meter with no readings for two days between full days',
      ['d-miss'],
      '2026-11-14T00:00:00+05:00',
      '2026-11-20T00:00:00+05:00',
      '4',
      '86',
    ],
    [
      'two meters on different halves of one day',
      ['d-h1', 'd-h2'],
      '2026-11-19T00:00:00+05:00',
      '2026-11-22T00:00:00+05:00',
      '1',
      '86',
    ],
  ];

  it.each(CASES)(
    '%s: day, hour and month reports show the same days',
    async (_n, devices, from, to, days, perDay) => {
      const periodDays = (Date.parse(to) - Date.parse(from)) / 86_400_000;
      const day = await preview(devices, 'day', from, to);
      expect(kpi(day, 'Average').label).toBe('Average per day');
      expect(kpi(day, 'Average').note).toBe(`data for ${days} of ${periodDays} days`);
      expect(kpi(day, 'Average').value).toBe(perDay);
      const month = await preview(devices, 'month', from, to);
      expect(kpi(month, 'Average').note).toBe(kpi(day, 'Average').note);
      expect(kpi(month, 'Average').value).toBe(perDay);
      const hour = await preview(devices, 'hour', from, to);
      expect(kpi(hour, 'Average').label).toBe('Average per hour');
      // the same time as hours: days x 24 (12 h for 0.5 day, 36 h for 1.5 days)
      const [dataHours, periodHours] = nums(kpi(hour, 'Average').note!);
      expect(periodHours).toBe(periodDays * 24);
      expect(Math.abs(dataHours! - Number(days) * 24)).toBeLessThanOrEqual(0.5);
      // 86.4 kWh a day is 3.6 kWh an hour (57.5 a day is 2.4)
      expect(Number(kpi(hour, 'Average').value)).toBeCloseTo(Number(perDay) / 24, 0);
    },
  );

  it('the gap meter over the whole month: the two silent days count, 4 of 30 days, 345.54 kWh over 3.9993 days', async () => {
    const m = await preview(
      ['d-miss'],
      'day',
      '2026-11-01T00:00:00+05:00',
      '2026-12-01T00:00:00+05:00',
    );
    expect(kpi(m, 'Total energy').value).toBe('346');
    expect(kpi(m, 'Average')).toMatchObject({ value: '86', note: 'data for 4 of 30 days' });
  });

  it('a period with no readings has no total and a dash for the average', async () => {
    const m = await preview(
      ['d-none'],
      'day',
      '2026-11-22T00:00:00+05:00',
      '2026-11-29T00:00:00+05:00',
    );
    expect(kpi(m, 'Total energy').value).toBe('\u2014');
    expect(kpi(m, 'Average')).toMatchObject({ value: '\u2014', note: 'no data in this period' });
    expect(kpi(m, 'Highest').value).toBe('\u2014');
  });
});
