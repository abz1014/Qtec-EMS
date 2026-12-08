import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';
import { seedHistory } from './history-seed';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/**
 * ems_energy day and month grains are clipped to [from, to): a window that starts mid-month (or
 * mid-day) must total the same energy at every grain. Data: counter e_multi on hist-1, one reading
 * every 5 minutes from 2025-03-29T00:00Z to 2025-04-03T00:00Z with an uneven step, so a bucket that
 * wrongly counts out-of-window energy cannot match by accident.
 */
describe('energy grain clipping e2e', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    await seedHistory(fixture.dsn);
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(`INSERT INTO tag (device_id, key, unit, is_counter)
                     VALUES ('hist-1', 'e_multi', 'Wh', true)`);
      await c.query(
        `INSERT INTO counter_reading (time, tag_id, value, quality)
         SELECT TIMESTAMPTZ '2025-03-29T00:00:00Z' + i * INTERVAL '5 minutes', t.id,
                100000 + i * 3 + (i * i) % 7, 0
           FROM generate_series(0, 1440) AS i
           CROSS JOIN LATERAL (SELECT id FROM tag WHERE device_id = 'hist-1' AND key = 'e_multi') t`,
      );
      await c.query(
        `SELECT ems_compute_energy('2025-03-28T00:00:00Z'::timestamptz, '2025-04-05T00:00:00Z'::timestamptz)`,
      );
      for (const cagg of ['energy_1h', 'energy_1d']) {
        await c.query(
          `CALL refresh_continuous_aggregate('${cagg}', '2025-03-01T00:00:00Z'::timestamptz, '2025-04-10T00:00:00Z'::timestamptz)`,
        );
      }
    } finally {
      await c.end();
    }
    app = await createApp(
      { databaseUrl: fixture.dsn, host: '127.0.0.1', port: 0, allowRemote: false, auth: 'off' },
      false,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    await fixture?.drop();
  });

  interface Point {
    ts: string;
    energy: string;
  }
  const series = async (grain: string, from: string, to: string): Promise<Point[]> => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/energy?deviceId=hist-1&tagKey=e_multi&grain=${grain}&from=${from}&to=${to}`,
    });
    expect(res.statusCode).toBe(200);
    return res.json().tags[0].series;
  };
  const sum = (s: Point[]): bigint => s.reduce((a, p) => a + BigInt(p.energy), 0n);
  const DAY_MS = 86_400_000;
  const PKT_MS = 5 * 3_600_000;
  /** Asia/Karachi day start (as ISO) of an instant. */
  const pktDay = (iso: string): string =>
    new Date(Math.floor((Date.parse(iso) + PKT_MS) / DAY_MS) * DAY_MS - PKT_MS).toISOString();
  const byDay = (hours: Point[]): Map<string, bigint> => {
    const m = new Map<string, bigint>();
    for (const p of hours) m.set(pktDay(p.ts), (m.get(pktDay(p.ts)) ?? 0n) + BigInt(p.energy));
    return m;
  };

  it('month grain over a mid-month window equals the day and hour grains', async () => {
    // 2025-03-30 12:00 PKT to 2025-04-02 15:00 PKT: starts mid-day, mid-month, crosses a month.
    const from = '2025-03-30T07:00:00Z';
    const to = '2025-04-02T10:00:00Z';
    const hours = await series('hour', from, to);
    const days = await series('day', from, to);
    const months = await series('month', from, to);

    expect(sum(hours)).toBeGreaterThan(0n);
    expect(sum(days)).toBe(sum(hours));
    expect(sum(months)).toBe(sum(hours));

    // March (PKT) bucket counts only March energy inside the window, April likewise.
    expect(months.map((m) => m.ts)).toEqual([
      '2025-02-28T19:00:00.000Z',
      '2025-03-31T19:00:00.000Z',
    ]);
    const marchEnd = Date.parse('2025-03-31T19:00:00Z');
    const inMarch = hours.filter((h) => Date.parse(h.ts) < marchEnd);
    expect(BigInt(months[0].energy)).toBe(sum(inMarch));
    expect(BigInt(months[1].energy)).toBe(sum(hours) - sum(inMarch));
  });

  it('day grain over a window that does not start at midnight equals the hour grain', async () => {
    const from = '2025-03-30T07:00:00Z'; // 12:00 PKT
    const to = '2025-04-02T10:00:00Z'; // 15:00 PKT
    const hours = await series('hour', from, to);
    const days = await series('day', from, to);
    const expected = byDay(hours);
    expect(days.map((d) => d.ts)).toEqual([...expected.keys()].sort());
    for (const d of days) expect(BigInt(d.energy)).toBe(expected.get(d.ts));
  });

  it('window inside one day clips both edges at day and month grain', async () => {
    const from = '2025-03-31T03:00:00Z';
    const to = '2025-03-31T09:00:00Z';
    const hours = await series('hour', from, to);
    const days = await series('day', from, to);
    const months = await series('month', from, to);
    expect(days).toHaveLength(1);
    expect(months).toHaveLength(1);
    expect(BigInt(days[0].energy)).toBe(sum(hours));
    expect(BigInt(months[0].energy)).toBe(sum(hours));
  });

  it('window of whole days is unchanged and still equals the hour grain', async () => {
    const from = '2025-03-30T19:00:00Z'; // 2025-03-31 00:00 PKT
    const to = '2025-04-01T19:00:00Z'; // 2025-04-02 00:00 PKT
    const hours = await series('hour', from, to);
    const days = await series('day', from, to);
    expect(days).toHaveLength(2);
    expect(sum(days)).toBe(sum(hours));
    expect(sum(await series('month', from, to))).toBe(sum(hours));
  });

  it('window edges off the hour: day, month and hour totals agree; clipped expectedMinutes', async () => {
    const from = '2025-03-30T07:20:00Z'; // 12:20 PKT
    const to = '2025-04-02T10:40:00Z'; // 15:40 PKT, crosses PKT day and month boundaries
    const hours = await series('hour', from, to);
    const days = await series('day', from, to);
    const months = await series('month', from, to);
    expect(sum(days)).toBe(sum(hours));
    expect(sum(months)).toBe(sum(hours));

    // leading-edge day: expected minutes run from `from` to the end of that PKT day (19:00Z)
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/energy?deviceId=hist-1&tagKey=e_multi&grain=day&from=${from}&to=${to}`,
    });
    const first = res.json().tags[0].series[0];
    expect(first.ts).toBe('2025-03-29T19:00:00.000Z');
    expect(first.expectedMinutes).toBe(11 * 60 + 40);
  });
});
