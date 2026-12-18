import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { Fixture, createFixture } from './db-fixture';

/**
 * Migration 0019 (C-3): the stored single tariff becomes version 1 "from the beginning" with the same rates; down drops
 * only the table; up again re-seeds from the (untouched) system_setting row. PostgreSQL only.
 */
const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');
const RATES = {
  schemaVersion: 1,
  currency: 'PKR',
  peakWindows: [{ startHour: 18, endHour: 22 }],
  peakRatePerKwh: 41,
  offPeakRatePerKwh: 32,
  mdiRatePerKw: 1250,
  fixedChargePerMonth: 150000,
};

describe('migration 0019 round trip', () => {
  let fixture: Fixture;
  let c: Client;
  const versions = async () =>
    (await c.query('SELECT effective_from, rates FROM app.tariff_version')).rows;

  beforeAll(async () => {
    // every migration file before 0019 (counts the files, so a 0017 or 0018 that merges first is included)
    const before = readdirSync(resolve(__dirname, '..', '..', '..', 'db', 'migrations')).filter(
      (f) => f.endsWith('.up.sql') && Number(f.slice(0, 4)) < 19,
    ).length;
    fixture = await createFixture(adminDsn, { migrateTo: before });
    c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    await c.query(`INSERT INTO app.system_setting (key, value) VALUES ('tariff_doc', $1::jsonb)`, [
      JSON.stringify({ v: RATES }),
    ]);
  });
  afterAll(async () => {
    await c?.end();
    await fixture?.drop();
  });

  it('up seeds version 1 from the stored tariff, from the beginning', async () => {
    fixture.migrate('up', 1);
    expect(await versions()).toEqual([{ effective_from: null, rates: RATES }]);
  });

  it('only one version may be "from the beginning" and starts must be whole hours', async () => {
    const ins = (from: string | null) =>
      c.query(
        `INSERT INTO app.tariff_version (id, effective_from, rates, created_at, updated_at)
         VALUES (gen_random_uuid(), $1, '{}'::jsonb, now(), now())`,
        [from],
      );
    await expect(ins(null)).rejects.toThrow();
    await expect(ins('2026-11-01T00:30:00+05:00')).rejects.toThrow();
    await ins('2026-11-01T00:00:00+05:00');
    await expect(ins('2026-11-01T00:00:00+05:00')).rejects.toThrow();
    await c.query(`DELETE FROM app.tariff_version WHERE effective_from IS NOT NULL`);
  });

  it('down drops the table and keeps the setting; up seeds again', async () => {
    fixture.migrate('down', 1);
    expect((await c.query(`SELECT to_regclass('app.tariff_version') AS t`)).rows[0].t).toBeNull();
    expect(
      (await c.query(`SELECT 1 FROM app.system_setting WHERE key = 'tariff_doc'`)).rowCount,
    ).toBe(1);
    fixture.migrate('up', 1);
    expect(await versions()).toEqual([{ effective_from: null, rates: RATES }]);
  });
});
