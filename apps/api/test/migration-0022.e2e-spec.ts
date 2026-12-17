import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/** Migration 0022 (F-17): collector heartbeat table and device.enabled_at. PostgreSQL only (SQL Server is frozen at 15). */
describe('migration 0022 collector heartbeat and device.enabled_at: up / down / up', () => {
  let fixture: Fixture;
  const q = async <T extends object = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T[]> => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      return (await c.query(sql, params)).rows as T[];
    } finally {
      await c.end();
    }
  };
  const objects = async () =>
    (
      await q<{ t: string | null; col: string | null; g: string | null }>(
        `SELECT to_regclass('collector_heartbeat')::text AS t,
                (SELECT column_name FROM information_schema.columns
                  WHERE table_name = 'device' AND column_name = 'enabled_at') AS col,
                (SELECT tgname FROM pg_trigger WHERE tgname = 'device_stamp_enabled_at' AND NOT tgisinternal)::text AS g`,
      )
    )[0]!;

  beforeAll(async () => {
    // stop at 0022 (counts the files up to and including 0022), so a later migration never changes what "down 1" removes
    const upTo22 = readdirSync(resolve(__dirname, '..', '..', '..', 'db', 'migrations')).filter(
      (f) => f.endsWith('.up.sql') && Number(f.slice(0, 4)) <= 22,
    ).length;
    fixture = await createFixture(adminDsn, { migrateTo: upTo22 });
  });
  afterAll(async () => {
    await fixture?.drop();
  });

  it('creates the table, the column and the trigger; a device created after it is stamped', async () => {
    expect(await objects()).toEqual({
      t: 'collector_heartbeat',
      col: 'enabled_at',
      g: 'device_stamp_enabled_at',
    });
    const rows = await q<{ enabled: boolean; enabled_at: Date | null }>(
      'SELECT enabled, enabled_at FROM device',
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.enabled_at !== null).toBe(r.enabled);
  });

  it('stamps enabled_at on an enabled insert and on a false -> true update, and only then', async () => {
    await q(
      `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
       VALUES ('e-on', 's1', 'on', 'generic', 90, 'tcp1', true),
              ('e-off', 's1', 'off', 'generic', 91, 'tcp1', false)`,
    );
    const at = async (id: string) =>
      (
        await q<{ enabled_at: Date | null }>('SELECT enabled_at FROM device WHERE id = $1', [id])
      )[0]!.enabled_at;
    const first = await at('e-on');
    expect(first).not.toBeNull();
    expect(await at('e-off')).toBeNull();
    // a rename or a repeated "enabled = true" never moves the time
    await q(`UPDATE device SET name = 'on2', enabled = true WHERE id = 'e-on'`);
    expect((await at('e-on'))!.getTime()).toBe(first!.getTime());
    // turned off keeps the old time; turned on again stamps a new one
    await q(`UPDATE device SET enabled = false WHERE id = 'e-on'`);
    expect((await at('e-on'))!.getTime()).toBe(first!.getTime());
    await q(`UPDATE device SET enabled = true WHERE id = 'e-off'`);
    expect(await at('e-off')).not.toBeNull();
  });

  it('the heartbeat table holds one row only', async () => {
    await q(
      `INSERT INTO collector_heartbeat (first_started_at, started_at, beat_at) VALUES (now(), now(), now())`,
    );
    await expect(
      q(
        `INSERT INTO collector_heartbeat (id, first_started_at, started_at, beat_at) VALUES (2, now(), now(), now())`,
      ),
    ).rejects.toThrow();
    await expect(
      q(
        `INSERT INTO collector_heartbeat (first_started_at, started_at, beat_at) VALUES (now(), now(), now())`,
      ),
    ).rejects.toThrow();
  });

  it('down removes everything, up brings it back empty', async () => {
    fixture.migrate('down', 1);
    expect(await objects()).toEqual({ t: null, col: null, g: null });
    expect(await q(`SELECT id FROM device WHERE id = 'e-on'`)).toHaveLength(1);
    fixture.migrate('up', 1);
    expect((await objects()).t).toBe('collector_heartbeat');
    // no backfill: devices that already exist keep "not known" (NULL)
    const rows = await q<{ enabled_at: Date | null }>('SELECT enabled_at FROM device');
    expect(rows.every((r) => r.enabled_at === null)).toBe(true);
    expect(await q('SELECT * FROM collector_heartbeat')).toHaveLength(0);
  });
});
