import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/** Migration 0017 (C-4, OD-05): up, down, up. PostgreSQL only (SQL Server is frozen at 15). */
describe('migration 0017 device retirement: up / down / up', () => {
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
  const objects = async () =>
    (
      await q<{ t: string; f: string; g: string; w: string }>(
        `SELECT to_regclass('app.device_retirement')::text AS t,
                to_regprocedure('app.device_retirement_clear()')::text AS f,
                to_regprocedure('app.device_retirement_set(text, timestamptz, text)')::text AS w,
                (SELECT tgname FROM pg_trigger WHERE tgname = 'device_retirement_clear' AND NOT tgisinternal)::text AS g`,
      )
    )[0]!;

  beforeAll(async () => {
    // stop at 0017 (counts the files up to and including 0017), so a later migration never changes what "down 1" removes
    const upTo17 = readdirSync(resolve(__dirname, '..', '..', '..', 'db', 'migrations')).filter(
      (f) => f.endsWith('.up.sql') && Number(f.slice(0, 4)) <= 17,
    ).length;
    fixture = await createFixture(adminDsn, { migrateTo: upTo17 });
  });
  afterAll(async () => {
    await fixture?.drop();
  });

  it('creates the table, the function and the trigger; existing devices get no date', async () => {
    expect(await objects()).toEqual({
      t: 'app.device_retirement',
      f: 'app.device_retirement_clear()',
      g: 'device_retirement_clear',
      w: 'app.device_retirement_set(text,timestamp with time zone,text)',
    });
    // mtr-11 is retired in the fixture and has no row: "retired with no known date"
    expect(await q('SELECT * FROM app.device_retirement')).toHaveLength(0);
  });

  it('down removes everything, up brings it back empty', async () => {
    await q(`INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('mtr-11', now())`);
    fixture.migrate('down', 1);
    expect(await objects()).toEqual({ t: null, f: null, g: null, w: null });
    // the device table is untouched
    expect(await q(`SELECT id FROM device WHERE id = 'mtr-11'`)).toHaveLength(1);
    fixture.migrate('up', 1);
    expect((await objects()).t).toBe('app.device_retirement');
    expect(await q('SELECT * FROM app.device_retirement')).toHaveLength(0);
  });

  it('the trigger removes the date when the device is enabled again', async () => {
    await q(`INSERT INTO app.device_retirement (device_id, retired_at) VALUES ('mtr-11', now())`);
    await q(`UPDATE device SET enabled = true WHERE id = 'mtr-11'`);
    expect(await q('SELECT * FROM app.device_retirement')).toHaveLength(0);
  });
});
