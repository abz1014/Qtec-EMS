import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { Fixture, createFixture } from './db-fixture';

/**
 * Migration 0023 (F-1): every site gets the default rule (06:00, A/B/C) from the beginning; down drops only the table;
 * up again seeds again. PostgreSQL only.
 */
const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

describe('migration 0023 production calendar: up / down / up', () => {
  let fixture: Fixture;
  let c: Client;
  const rules = async () =>
    (
      await c.query(
        'SELECT site_id, effective_from, day_start, shifts FROM app.production_calendar_rule ORDER BY site_id',
      )
    ).rows;
  const sites = async () =>
    (await c.query('SELECT id FROM site ORDER BY id')).rows.map((r) => r.id);

  beforeAll(async () => {
    // stop just before 0023 (counts the files numbered below it), so 0023 itself is applied by the first test and
    // a later migration never changes what "down 1" removes
    const before = readdirSync(resolve(__dirname, '..', '..', '..', 'db', 'migrations')).filter(
      (f) => f.endsWith('.up.sql') && Number(f.slice(0, 4)) < 23,
    ).length;
    fixture = await createFixture(adminDsn, { migrateTo: before });
    c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    await c.query(
      `INSERT INTO site (id, name, timezone) VALUES ('s2', 'Second site', 'Asia/Kolkata')`,
    );
  });
  afterAll(async () => {
    await c?.end();
    await fixture?.drop();
  });

  it('gives every site the default rule from the beginning', async () => {
    fixture.migrate('up', 1);
    const ids = await sites();
    expect(ids).toEqual(['s1', 's2']);
    const rows = await rules();
    expect(rows.map((r) => r.site_id)).toEqual(ids);
    for (const r of rows) {
      expect(r.effective_from).toBeNull();
      expect(r.day_start).toBe('06:00');
      expect(r.shifts).toEqual([
        { name: 'A', start: '06:00', lengthMinutes: 480 },
        { name: 'B', start: '14:00', lengthMinutes: 480 },
        { name: 'C', start: '22:00', lengthMinutes: 480 },
      ]);
    }
  });

  it('keeps one "from the beginning" rule per site, one rule per start date, and a real day start', async () => {
    const site = (await sites())[0]!;
    const ins = (from: string | null, dayStart = '07:00') =>
      c.query(
        `INSERT INTO app.production_calendar_rule (id, site_id, effective_from, day_start, shifts, created_at, updated_at)
         VALUES (gen_random_uuid(), $1, $2, $3, '[{"name":"A","start":"07:00","lengthMinutes":1440}]'::jsonb, now(), now())`,
        [site, from, dayStart],
      );
    await expect(ins(null)).rejects.toThrow();
    await expect(ins('2026-12-20', '25:00')).rejects.toThrow();
    await expect(ins('2026-12-20', '7:00')).rejects.toThrow();
    await ins('2026-12-20');
    await expect(ins('2026-12-20')).rejects.toThrow();
    await c.query('DELETE FROM app.production_calendar_rule WHERE effective_from IS NOT NULL');
  });

  it('down drops the table; up seeds the default again', async () => {
    fixture.migrate('down', 1);
    expect(
      (await c.query(`SELECT to_regclass('app.production_calendar_rule') AS t`)).rows[0].t,
    ).toBeNull();
    fixture.migrate('up', 1);
    expect((await rules()).map((r) => r.site_id)).toEqual(await sites());
  });
});
