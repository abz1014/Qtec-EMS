import { randomBytes } from 'node:crypto';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE, SESSION_COOKIE } from '@qtech-ems/contracts';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { loadConfig } from '../src/config';
import { SessionRepository, UserRepository } from '../src/app-db/app.repositories';
import { HistoryRepository } from '../src/history/history.repository';
import { hashToken } from '../src/auth/auth.service';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/**
 * B-1: Energy Usage average per production day on the real database (production day 06:00 to 06:00, owner answers 2
 * and 2a). Every meter counts 60 Wh a minute (86.4 kWh a day) while it reads, a reading every minute. Estimated
 * (gap) minutes count as data and are named (answer 2, I-4).
 *
 *  d-part   readings 00:00 to 11:59 on 3 Nov only. 719 one-minute steps = 719 min = 11.98 h = 0.4993 day
 *           ("0.5 of 3 production days"); 719 x 60 Wh = 43.14 kWh; 43.14 / 0.4993 = 86.4 per day.
 *  d-h1/h2  one meter reads the first half of 20 Nov (00:00 to 11:59), the other the second half (12:00 to 23:59):
 *           719 + 719 = 1,438 min of different hours = 0.9986 day ("1 of 3 days"), energy 86.28 kWh, 86.4 per day;
 *           the largest-meter rule would give half a day (172 per day).
 */
describe('Energy Usage average on PostgreSQL (B-1)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let token = '';
  const CSRF = { [CSRF_HEADER]: CSRF_VALUE };
  const METERS = ['d-part', 'd-h1', 'd-h2', 'd-none', 'd-gap', 'd-full'];
  /** Only for the identity test (read through the repository): not in the hierarchy. */
  const EXTRA = ['d-wrap', 'd-zero', 'd-saw', 'd-ret'];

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
      for (const [k, id] of [...METERS, ...EXTRA].entries()) {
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
        readings('d-h1', T('20', '00:00'), 720, 4_000_000),
        readings('d-h2', T('20', '12:00'), 720, 5_000_000),
        // d-gap: reads 08:00 to 11:59 on 10 Nov (240 min), silent for 2 h, reads 14:00 to 17:59 (240 min); the counter
        // kept counting, so the 2 h gap is spread over its minutes and is estimated
        readings('d-gap', T('10', '08:00'), 240, 7_000_000),
        readings('d-gap', T('10', '14:00'), 240, 7_000_000 + 60 * 360),
        // d-full: every minute of 5 to 7 Nov (3 whole days), and the 8 Nov up to 09:00 (a part day)
        readings('d-full', T('05', '00:00'), 3 * 1440 + 9 * 60, 9_000_000),
      ];
      // identity cases (counter modulus 1,000,000 for the rollover meter)
      await pg.query(
        `UPDATE tag SET meta = '{"rollover_modulus":"1000000"}' WHERE device_id = 'd-wrap'`,
      );
      const tagOf = `JOIN tag t ON t.device_id = $D AND t.key = 'e_act_del'`;
      const series = (dev: string, start: string, n: number, value: string, skip = 'false') =>
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT TIMESTAMPTZ '${start}' + i * INTERVAL '1 minute', t.id, ${value}, 0
           FROM generate_series(0, ${n - 1}) AS i ${tagOf.replace('$D', `'${dev}'`)}
          WHERE NOT (${skip})`;
      q.push(
        // d-wrap: every minute of 12 to 14 Nov except 10:49 to 11:20 on the 12th, and the counter wraps inside that gap
        // (status 3 over 33 minutes: it counts in neither n_gap nor n_reset)
        series(
          'd-wrap',
          T('12', '00:00'),
          3 * 1440,
          '(961020 + 60 * i) % 1000000',
          'i BETWEEN 649 AND 680',
        ),
        // d-zero: 17 Nov to 19 Nov; silent 23:00 to 01:00 over midnight with the counter standing still (measured zero)
        series('d-zero', T('17', '00:00'), 1380, '2000000 + 60 * i'),
        series('d-zero', T('18', '01:00'), 2820, '2000000 + 60 * 1379 + 60 * i'),
        // d-saw: every other day of Sep and Oct has all its minutes: more than 24 runs of days without
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT TIMESTAMPTZ '2026-09-01T00:00:00+05:00' + (d * 2880 + i) * INTERVAL '1 minute', t.id, 3000000 + 60 * (d * 2880 + i), 0
           FROM generate_series(0, 29) AS d, generate_series(0, 1439) AS i
           JOIN tag t ON t.device_id = 'd-saw' AND t.key = 'e_act_del'`,
        // d-ret: 21 to 24 Nov, retired at 23 Nov 12:00
        series('d-ret', T('21', '00:00'), 4 * 1440, '6000000 + 60 * i'),
      );
      for (const sql of q) await pg.query(sql);
      await pg.query(`UPDATE device SET enabled = false WHERE id = 'd-ret'`);
      await pg.query(
        `INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('d-ret', '2026-11-23T12:00:00+05:00')`,
      );
      // gap energy is spread from the migration's own time on; this data is older, so move the start back (as gap-spread.e2e does)
      await pg.query(
        `UPDATE ems_gap_spread_setting SET enabled = true, effective_from = '2000-01-01+00'`,
      );
      await pg.query(
        `SELECT ems_compute_energy('2026-08-30T00:00:00Z'::timestamptz, '2026-12-02T00:00:00Z'::timestamptz)`,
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

  it('a part day (12 h): 43.14 kWh over 0.4993 day = 86 per day, "data for 0.5 of 3 production days"', async () => {
    const m = await preview(
      ['d-part'],
      'day',
      '2026-11-02T00:00:00+05:00',
      '2026-11-05T00:00:00+05:00',
    );
    expect(kpi(m, 'Total energy').value).toBe('43');
    expect(kpi(m, 'Average')).toMatchObject({
      label: 'Average per production day',
      value: '86',
      note: 'data for 0.5 of 3 production days',
    });
  });

  it('a meter that reads half of one day in a 30-day month: 0.5 day with data', async () => {
    const m = await preview(
      ['d-h1'],
      'day',
      '2026-11-01T00:00:00+05:00',
      '2026-12-01T00:00:00+05:00',
    );
    // 719 min = 0.4993 day: "0.5 of 30 days"; 43.14 kWh / 0.4993 = 86 (the old figure divided by 20 buckets: 2)
    expect(kpi(m, 'Average')).toMatchObject({
      value: '86',
      note: 'data for 0.5 of 30 production days',
    });
  });

  it('two meters on different halves of one day: the hours are a union, 1 of 3 production days (not half a day)', async () => {
    const m = await preview(
      ['d-h1', 'd-h2'],
      'day',
      '2026-11-19T00:00:00+05:00',
      '2026-11-22T00:00:00+05:00',
    );
    // 86.28 kWh over 1,438 min = 0.9986 day = 86.4 per day
    expect(kpi(m, 'Total energy').value).toBe('86');
    expect(kpi(m, 'Average')).toMatchObject({
      value: '86',
      note: 'data for 1 of 3 production days',
    });
  });

  it('a period with no readings has no total and a dash for the average and the highest day', async () => {
    const m = await preview(
      ['d-none'],
      'day',
      '2026-11-22T00:00:00+05:00',
      '2026-11-29T00:00:00+05:00',
    );
    expect(kpi(m, 'Total energy').value).toBe('\u2014');
    expect(kpi(m, 'Average')).toMatchObject({ value: '\u2014', note: 'no data in this period' });
    expect(kpi(m, 'Highest').value).toBe('-');
  });

  it('estimated (gap) minutes count as data and are named', async () => {
    const m = await preview(
      ['d-gap'],
      'day',
      '2026-11-09T00:00:00+05:00',
      '2026-11-12T00:00:00+05:00',
    );
    // 240 + 240 measured minutes plus the 2 h gap between them (estimated, 121 min with the step into it) = 601 min
    // = 0.417 production day; 36.06 kWh / 0.417 = 86 per day (without the estimated time it would be 108)
    expect(kpi(m, 'Total energy').value).toBe('36');
    expect(kpi(m, 'Average')).toMatchObject({
      value: '86',
      note: 'data for 0.4 of 3 production days. Includes 2 h 1 min of estimated energy (from meter counter)',
    });
  });

  it('GET /energy/average gives the basis the report used, and counts to the time of the report', async () => {
    const get = async (qs: string) => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/energy/average?siteId=s1&${qs}`,
        headers: { cookie: `${SESSION_COOKIE}=${token}` },
      });
      expect(res.statusCode).toBe(200);
      return res.json() as Record<string, unknown>;
    };
    const win = 'from=2026-11-19T00:00:00%2B05:00&to=2026-11-22T00:00:00%2B05:00&unit=day';
    // the two halves of one day on two meters: a union of hours, 1 of 3 days (the same as the report above)
    const b = await get(`${win}&deviceId=d-h1&deviceId=d-h2`);
    expect(b).toMatchObject({ unit: 'day', periodUnits: 3, estimatedMinutes: 0 });
    expect(b.dataUnits as number).toBeCloseTo(1438 / 1440, 5);
    expect(b.running).toBeUndefined();
    // a comma list is the same list; a meter with no readings adds nothing
    expect(await get(`${win}&deviceId=d-h1,d-h2,d-none`)).toEqual(b);
    // a period that is still running counts to `now` and says so (answer 2b): 20 Nov 18:00, shift B
    const run = await get(
      'from=2026-11-19T00:00:00%2B05:00&to=2026-11-22T00:00:00%2B05:00&unit=day&deviceId=d-h1&now=2026-11-20T18:00:00%2B05:00',
    );
    expect(run.running).toEqual({ asOf: '20 Nov, 18:00', shift: 'B' });
    expect(run.periodUnits as number).toBeCloseTo(0.25 + 1 + 0.5, 5);
    // missing meters
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/energy/average?${win}`,
      headers: { cookie: `${SESSION_COOKIE}=${token}` },
    });
    expect(res.statusCode).toBe(400);
  });

  it('the request is bounded: a meter of another site, an unknown one, or too much at once is a 400', async () => {
    const pg = new Client({ connectionString: fixture.dsn });
    await pg.connect();
    try {
      // a second site with a meter of its own: the average must not read it for the first site
      await pg.query(
        `INSERT INTO site (id, name) VALUES ('s2', 'Other site') ON CONFLICT DO NOTHING`,
      );
      await pg.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ('o-1', 's2', 'o-1', 'generic', 99, 'tcp1', true)`,
      );
      await pg.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ('o-1', 'e_act_del', 'Wh', true)`,
      );
    } finally {
      await pg.end();
    }
    const url = (qs: string) => `/api/v1/energy/average?${qs}`;
    const get = (qs: string) =>
      app.inject({
        method: 'GET',
        url: url(qs),
        headers: { cookie: `${SESSION_COOKIE}=${token}` },
      });
    const win = 'from=2026-11-19T00:00:00%2B05:00&to=2026-11-22T00:00:00%2B05:00&unit=day';
    const other = await get(`siteId=s1&${win}&deviceId=o-1`);
    expect(other.statusCode).toBe(400);
    expect(other.body).toContain('does not belong to site');
    expect((await get(`siteId=s1&${win}&deviceId=nope`)).statusCode).toBe(400);
    // two sites exist now: without a siteId the call is refused, with it the answer is the site's own
    expect((await get(`${win}&deviceId=d-h1`)).statusCode).toBe(400);
    expect((await get(`siteId=s1&${win}&deviceId=d-h1`)).statusCode).toBe(200);
    // the size cap: 70 meters over 5 years is 127,820 meter-days, more than 300 meters x 366 days
    const pg2 = new Client({ connectionString: fixture.dsn });
    await pg2.connect();
    try {
      await pg2.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         SELECT 'c-' || i, 's1', 'c-' || i, 'generic', 200 + i, 'tcp1', true FROM generate_series(1, 70) AS i`,
      );
    } finally {
      await pg2.end();
    }
    const many = Array.from({ length: 70 }, (_v, i) => `c-${i + 1}`).join(',');
    const big = await get(
      `siteId=s1&unit=day&from=2021-01-01T00:00:00%2B05:00&to=2026-01-01T00:00:00%2B05:00&deviceId=${many}`,
    );
    expect(big.statusCode).toBe(400);
    expect(big.body).toContain('too big for one report');
    expect(JSON.parse(big.body).details).toEqual({ code: 'too_big' });
  });

  /** The hours of the best meter, by the plain way: every hour row of the window (no day shortcut), per retirement cut. */
  const reference = async (pg: Client, ids: number[], from: string, to: string) => {
    const cuts = new Map<number, string>();
    for (const r of (
      await pg.query(
        `SELECT t.id, r.retired_at FROM tag t JOIN device d ON d.id = t.device_id AND NOT d.enabled
           JOIN app.device_retirement r ON r.device_id = d.id
          WHERE t.id = ANY($1::integer[]) AND r.retired_at < $2::timestamptz`,
        [ids, to],
      )
    ).rows)
      cuts.set(Number(r.id), r.retired_at.toISOString());
    const groups = new Map<string, number[]>();
    for (const id of ids) {
      const end = cuts.get(id) ?? new Date(to).toISOString();
      groups.set(end, [...(groups.get(end) ?? []), id]);
    }
    const best = new Map<number, number[]>();
    for (const [end, g] of groups) {
      const rows = (
        await pg.query(
          `SELECT DISTINCT ON (x.ts) x.ts, c.minutes::float8 AS minutes, least(x.n_gap, c.minutes)::float8 AS estimated
             FROM ems_energy($1::integer[], $2::timestamptz, $3::timestamptz, 'hour') x
            CROSS JOIN LATERAL (SELECT least(x.minutes, greatest(0, extract(epoch FROM (
                     least(x.ts + INTERVAL '1 hour', $4::timestamptz) - greatest(x.ts, $2::timestamptz))) / 60)) AS minutes) c
            WHERE x.energy IS NOT NULL AND c.minutes > 0
            ORDER BY x.ts, c.minutes DESC, least(x.n_gap, c.minutes) ASC`,
          [g, from, end, to],
        )
      ).rows;
      for (const r of rows) {
        const k = r.ts.getTime();
        const m = Number(r.minutes);
        const e = Number(r.estimated);
        const had = best.get(k);
        if (!had || m > had[1]! || (m === had[1] && e < had[2]!)) best.set(k, [k, m, e]);
      }
    }
    return [...best.values()].sort((a, b) => a[0]! - b[0]!);
  };

  it('whole days are read as day rows and the hours are the same as reading every hour row', async () => {
    const pg = new Client({ connectionString: fixture.dsn });
    await pg.connect();
    try {
      const repo = app.get(HistoryRepository);
      const idOf = async (d: string) =>
        (await pg.query(`SELECT id FROM tag WHERE device_id = $1 AND key = 'e_act_del'`, [d]))
          .rows[0].id as number;
      const all = await Promise.all([...METERS, ...EXTRA].map(idOf));
      const full = [await idOf('d-full')];
      const windows: [string, string][] = [
        ['2026-11-01T00:00:00+05:00', '2026-12-01T00:00:00+05:00'],
        ['2026-11-05T03:00:00+05:00', '2026-11-07T17:30:00+05:00'],
        ['2026-11-04T12:00:00+05:00', '2026-11-08T05:00:00+05:00'],
        ['2026-11-09T00:00:00+05:00', '2026-11-12T00:00:00+05:00'],
        ['2026-11-05T00:00:00+05:00', '2026-11-06T00:00:00+05:00'],
        // a start that is not on the hour, over the rollover, the zero stretch and the retired meter
        ['2026-11-12T00:20:00+05:00', '2026-11-15T00:00:00+05:00'],
        ['2026-11-16T18:35:00+05:00', '2026-11-19T06:00:00+05:00'],
        ['2026-11-21T06:00:00+05:00', '2026-11-25T06:00:00+05:00'],
        // 60 days: more than 24 runs of days to read as hours
        ['2026-09-01T00:00:00+05:00', '2026-10-30T00:00:00+05:00'],
      ];
      for (const ids of [
        all,
        full,
        [await idOf('d-gap')],
        [await idOf('d-part'), await idOf('d-h1')],
        [await idOf('d-wrap')],
        [await idOf('d-zero')],
        [await idOf('d-saw')],
        [await idOf('d-ret')],
        [await idOf('d-ret'), await idOf('d-full'), await idOf('d-wrap')],
      ]) {
        for (const [from, to] of windows) {
          const got = (await repo.dataHours(ids, new Date(from), new Date(to))).map((h) => [
            h.ts.getTime(),
            h.minutes,
            h.estimated,
          ]);
          expect(got).toEqual(await reference(pg, ids, from, to));
        }
      }
      // the day with the rollover inside a gap is NOT taken as a whole day: its hours keep the hour-row minutes
      const wrapHours = await repo.dataHours(
        [await idOf('d-wrap')],
        new Date('2026-11-12T00:00:00+05:00'),
        new Date('2026-11-13T00:00:00+05:00'),
      );
      expect(wrapHours.reduce((a, h) => a + h.minutes, 0)).toBeLessThan(1440);
      // the shortcut is really taken: three whole days are 72 hours of 60 minutes
      const hours = await repo.dataHours(full, new Date(windows[0]![0]), new Date(windows[0]![1]));
      expect(hours.filter((h) => h.minutes === 60 && h.estimated === 0).length).toBe(3 * 24 + 8);
    } finally {
      await pg.end();
    }
  });

  it('MAX_REPORT_METER_DAYS reaches the running API (owner answer B4)', async () => {
    const small = await createApp(
      loadConfig({
        DATABASE_URL: fixture.dsn,
        AUTH: 'off',
        LIVE_URL: 'off',
        WEATHER_ENABLED: '0',
        MAX_REPORT_METER_DAYS: '5',
      }),
      false,
    );
    try {
      await small.init();
      await small.getHttpAdapter().getInstance().ready();
      const ask = (to: string) =>
        small.inject({
          method: 'GET',
          url: `/api/v1/energy/average?siteId=s1&deviceId=d-h1&unit=day&from=2026-11-01T00:00:00Z&to=${to}`,
        });
      expect((await ask('2026-11-06T00:00:00Z')).statusCode).toBe(200);
      const over = await ask('2026-11-07T00:00:00Z');
      expect(over.statusCode).toBe(400);
      expect(over.body).toContain('too_big');
    } finally {
      await small.close();
    }
  });
});
