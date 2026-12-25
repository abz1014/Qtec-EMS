import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/** Migration 0026 (F-17, answer B1): device_last_good, filled from the last 30 days. PostgreSQL only. */
describe('migration 0026 device_last_good: up / down / up', () => {
  let fixture: Fixture;
  const q = async <T extends object = Record<string, unknown>>(sql: string): Promise<T[]> => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      return (await c.query(sql)).rows as T[];
    } finally {
      await c.end();
    }
  };
  const table = async () =>
    (await q<{ t: string | null }>(`SELECT to_regclass('device_last_good')::text AS t`))[0]!.t;
  const stored = () =>
    q<{ device_id: string; age_min: number }>(
      `SELECT device_id, round(extract(epoch FROM (now() - last_good_at)) / 60)::int AS age_min
         FROM device_last_good ORDER BY device_id`,
    );

  beforeAll(async () => {
    const before26 = readdirSync(resolve(__dirname, '..', '..', '..', 'db', 'migrations')).filter(
      (f) => f.endsWith('.up.sql') && Number(f.slice(0, 4)) < 26,
    ).length;
    fixture = await createFixture(adminDsn, { migrateTo: before26 });
    // mtr-10: good 40 min ago, a newer bad minute, a newer good row on its COUNTER tag (must not count).
    // and a good row dated tomorrow (a wrong clock: must not count). mtr-11: only an old good reading (31 days): outside the fill. empty-1: never reported.
    await q(
      `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
       SELECT now() - v.age, t.id, v.val, v.val, v.val, v.good, 6, v.quality
         FROM (VALUES ('mtr-10', 'p_total', INTERVAL '40 minutes', 6, 0, 1),
                      ('mtr-10', 'p_total', INTERVAL '10 minutes', 0, 2, NULL),
                      ('mtr-10', 'e_import', INTERVAL '5 minutes', 6, 0, 1),
                      ('mtr-11', 'p_total', INTERVAL '31 days', 6, 0, 1),
                      ('mtr-10', 'p_total', INTERVAL '-1 day', 6, 0, 1)) AS v(dev, key, age, good, quality, val)
         JOIN tag t ON t.device_id = v.dev AND t.key = v.key`,
    );
    fixture.migrate('up', 1);
  });
  afterAll(async () => {
    await fixture?.drop();
  });

  it('fills the newest good analog minute of the last 30 days only', async () => {
    expect(await table()).toBe('device_last_good');
    expect(await stored()).toEqual([{ device_id: 'mtr-10', age_min: 40 }]);
  });

  it('lets the API role read it', async () => {
    const r = await q<{ ok: boolean }>(
      `SELECT has_table_privilege('ems_app_rw', 'device_last_good', 'SELECT') AS ok`,
    );
    expect(r[0]!.ok).toBe(true);
  });

  it('down drops the table; up builds it again with the same values', async () => {
    fixture.migrate('down', 1);
    expect(await table()).toBeNull();
    fixture.migrate('up', 1);
    expect(await stored()).toEqual([{ device_id: 'mtr-10', age_min: 40 }]);
  });
});
