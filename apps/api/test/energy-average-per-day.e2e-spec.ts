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
 * B-1: Energy Usage "average per day" against the real database. One meter counts 60 Wh every minute, but only on
 * three site days of November 2026 (the 5th, 12th and 20th; readings every minute from 00:00 to 23:59). The other
 * 27 days have no readings. The counter carries on from where it stopped, so nothing is hidden in the jumps.
 * Hand check: a day has 1,439 minute-to-minute steps of 60 Wh = 86.34 kWh, three days = 259.02 kWh (the service's
 * own total, shown as 259, is the figure compared with). Average = total / 3 days = 86, shown with "data for 3 of
 * 30 days". The old rule divided by the 20 buckets up to the last reading and would show 13.
 */
describe('Energy Usage average per day on PostgreSQL (B-1)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let token = '';
  const CSRF = { [CSRF_HEADER]: CSRF_VALUE };

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    const pg = new Client({ connectionString: fixture.dsn });
    await pg.connect();
    try {
      await pg.query(
        `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
      );
      await pg.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
         VALUES ('d-avg', 's1', 'Average meter', 'generic', 90, 'tcp1', true)`,
      );
      await pg.query(
        `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ('d-avg', 'e_act_del', 'Wh', true)`,
      );
      // site days 5, 12 and 20 of November 2026 (Pakistan time = UTC+5): day n starts at 2026-10-31T19:00Z + (n-1) days
      await pg.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT TIMESTAMPTZ '2026-10-31T19:00:00Z' + (d.n - 1) * INTERVAL '1 day' + i * INTERVAL '1 minute', t.id,
                1000000 + 60 * (i + 1440 * d.k), 0
           FROM generate_series(0, 1439) AS i
           CROSS JOIN (VALUES (5, 0), (12, 1), (20, 2)) AS d(n, k)
           JOIN tag t ON t.device_id = 'd-avg' AND t.key = 'e_act_del'`,
      );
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
          {
            id: 'm-avg',
            parentId: 'plant',
            kind: 'meter',
            name: 'Average meter',
            deviceId: 'd-avg',
            isTotal: true,
          },
        ],
      }),
    });
    if (put.statusCode !== 200) throw new Error(put.body);
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  const preview = async (from: string, to: string) => {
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
        sources: [],
        period: 'custom',
        from,
        to,
        rollup: 'day',
      }),
    });
    expect(res.statusCode).toBe(200);
    return res.json() as { kpis: { label: string; value: string; note?: string }[] };
  };
  const kpi = (m: { kpis: { label: string; value: string; note?: string }[] }, label: string) =>
    m.kpis.find((k) => k.label === label)!;

  it('three days with data in a 30-day month: the average is the total over 3 days, not over the days up to the last reading', async () => {
    const m = await preview('2026-11-01T00:00:00+05:00', '2026-12-01T00:00:00+05:00');
    const total = Number(kpi(m, 'Total energy').value.replace(/,/g, ''));
    // 3 days x 1,439 steps x 60 Wh = 258.66 kWh -> 259 shown
    expect(total).toBe(259);
    const avg = kpi(m, 'Average per day');
    expect(avg.label).toBe('Average per day');
    expect(avg.note).toBe('data for 3 of 30 days');
    // old rule: 258.66 / 20 buckets = 12.9 (13); new rule: 258.66 / 3 = 86.2 (86)
    expect(avg.value).toBe('86');
  });

  it('a period with no readings has no total and a dash for the average', async () => {
    const m = await preview('2026-11-22T00:00:00+05:00', '2026-11-29T00:00:00+05:00');
    expect(kpi(m, 'Total energy').value).toBe('\u2014');
    expect(kpi(m, 'Average per day')).toMatchObject({
      value: '\u2014',
      note: 'no data in this period',
    });
  });
});
