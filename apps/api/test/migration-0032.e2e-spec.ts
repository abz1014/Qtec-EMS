import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/** Migration 0032 (owner answer 93): earlier retirements are kept. PostgreSQL only (SQL Server is frozen at 15). */
describe('migration 0032 device retirement history: up / down / up', () => {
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
  const history = () =>
    q<{ device_id: string; at: string; set_by: string | null }>(
      `SELECT device_id, to_char(retired_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI') AS at, set_by
         FROM app.device_retirement_history ORDER BY id`,
    );
  const retire = (at: string) =>
    q(`SELECT * FROM app.device_retirement_set('mtr-11', '${at}', 'u1')`);
  const enable = (v: boolean) => q(`UPDATE device SET enabled = ${v} WHERE id = 'mtr-11'`);
  const current = () => q(`SELECT * FROM app.device_retirement`);

  beforeAll(async () => {
    // stop at 0032, so a later migration never changes what "down 1" removes
    const upTo32 = readdirSync(resolve(__dirname, '..', '..', '..', 'db', 'migrations')).filter(
      (f) => f.endsWith('.up.sql') && Number(f.slice(0, 4)) <= 32,
    ).length;
    fixture = await createFixture(adminDsn, { migrateTo: upTo32 });
  });
  afterAll(async () => {
    await fixture?.drop();
  });

  it('a meter retired twice keeps both records, and the current date is empty while it runs', async () => {
    await retire('2025-03-01T00:00:00Z');
    await enable(true);
    expect(await current()).toHaveLength(0);
    await enable(false);
    expect(await current()).toHaveLength(0);
    await retire('2025-05-01T00:00:00Z');
    const [set] = await q<{ set_at: Date }>(`SELECT set_at FROM app.device_retirement`);
    await enable(true);
    const [kept] = await q<{ set_at: Date; age: string }>(
      `SELECT set_at, extract(epoch FROM now() - ended_at)::text AS age
         FROM app.device_retirement_history ORDER BY id DESC LIMIT 1`,
    );
    expect(kept!.set_at).toEqual(set!.set_at);
    expect(Number(kept!.age)).toBeGreaterThanOrEqual(0);
    expect(Number(kept!.age)).toBeLessThan(60);
    expect(await history()).toEqual([
      { device_id: 'mtr-11', at: '2025-03-01T00:00', set_by: 'u1' },
      { device_id: 'mtr-11', at: '2025-05-01T00:00', set_by: 'u1' },
    ]);
    // switched off and on with no date: no new record
    await enable(false);
    await enable(true);
    expect(await history()).toHaveLength(2);
    await enable(false);
  });

  it('the API role may read the records and not change them', async () => {
    const [r] = await q(
      `SELECT has_table_privilege('ems_app_rw', 'app.device_retirement_history', 'SELECT') AS s,
              has_table_privilege('ems_app_rw', 'app.device_retirement_history', 'INSERT,UPDATE,DELETE') AS w`,
    );
    expect(r).toEqual({ s: true, w: false });
  });

  it('down restores the old trigger and keeps current dates; up works again', async () => {
    await retire('2025-06-01T00:00:00Z');
    fixture.migrate('down', 1);
    expect(await q(`SELECT to_regclass('app.device_retirement_history')::text AS t`)).toEqual([
      { t: null },
    ]);
    expect(await current()).toHaveLength(1);
    await enable(true); // the 0017 behaviour: the date is simply removed
    expect(await current()).toHaveLength(0);
    await enable(false);
    fixture.migrate('up', 1);
    expect(await history()).toEqual([]);
    await retire('2025-07-01T00:00:00Z');
    await enable(true);
    expect(await history()).toHaveLength(1);
  });
});
