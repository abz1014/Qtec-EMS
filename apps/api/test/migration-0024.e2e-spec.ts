import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/** Migration 0024 (Trends T-1): the `wiring` device setting. up, down, up. PostgreSQL only (SQL Server is frozen at 15). */
describe('migration 0024 device setting wiring: up / down / up', () => {
  let fixture: Fixture;
  const run = async (sql: string): Promise<void> => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      await c.query(sql);
    } finally {
      await c.end();
    }
  };
  const rows = async (): Promise<{ key: string }[]> => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      return (await c.query('SELECT key FROM app.device_setting ORDER BY key')).rows;
    } finally {
      await c.end();
    }
  };
  const insert = (key: string, v: number) =>
    run(
      `INSERT INTO app.device_setting (device_id, key, value) VALUES ('mtr-10', '${key}', '{"v": ${v}}')`,
    );

  beforeAll(async () => {
    // stop at 0024 (counts the files up to and including 0024), so a later migration never changes what "down 1" removes
    const upTo24 = readdirSync(resolve(__dirname, '..', '..', '..', 'db', 'migrations')).filter(
      (f) => f.endsWith('.up.sql') && Number(f.slice(0, 4)) <= 24,
    ).length;
    fixture = await createFixture(adminDsn, { migrateTo: upTo24 });
  });
  afterAll(async () => {
    await fixture?.drop();
  });

  it('accepts wiring 3 and 4 and refuses other values and unknown keys', async () => {
    await insert('wiring', 3);
    await run(`UPDATE app.device_setting SET value = '{"v": 4}' WHERE key = 'wiring'`);
    await expect(insert('wiring', 5)).rejects.toThrow();
    await expect(insert('nope', 1)).rejects.toThrow();
    expect(await rows()).toEqual([{ key: 'wiring' }]);
  });

  it('down removes the wiring rows and the key; the other settings stay; up allows it again', async () => {
    await insert('rated_kva', 630);
    fixture.migrate('down', 1);
    expect(await rows()).toEqual([{ key: 'rated_kva' }]);
    await expect(insert('wiring', 3)).rejects.toThrow();
    fixture.migrate('up', 1);
    await insert('wiring', 3);
    expect((await rows()).map((r) => r.key)).toEqual(['rated_kva', 'wiring']);
  });
});
