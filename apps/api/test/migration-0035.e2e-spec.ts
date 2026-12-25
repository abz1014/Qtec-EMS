import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/** Migration 0035 (owner answers 196 and 201): an incident end can be marked approximate. PostgreSQL only. */
describe('migration 0035 incident end approximate: up / down / up', () => {
  let fixture: Fixture;
  const q = async (sql: string): Promise<Record<string, unknown>[]> => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      return (await c.query(sql)).rows as Record<string, unknown>[];
    } finally {
      await c.end();
    }
  };
  const column = () =>
    q(`SELECT data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = 'app' AND table_name = 'incident' AND column_name = 'end_approximate'`);

  beforeAll(async () => {
    // stop at 0035, so a later migration never changes what "down 1" removes
    const upTo35 = readdirSync(resolve(__dirname, '..', '..', '..', 'db', 'migrations')).filter(
      (f) => f.endsWith('.up.sql') && Number(f.slice(0, 4)) <= 35,
    ).length;
    fixture = await createFixture(adminDsn, { migrateTo: upTo35 });
  });
  afterAll(async () => {
    await fixture?.drop();
  });

  it('adds the mark, off for every incident, and removes it again', async () => {
    const added = [{ data_type: 'boolean', is_nullable: 'NO', column_default: 'false' }];
    expect(await column()).toEqual(added);
    fixture.migrate('down', 1);
    expect(await column()).toEqual([]);
    fixture.migrate('up');
    expect(await column()).toEqual(added);
  });
});
