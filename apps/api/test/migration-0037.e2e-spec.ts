import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { Fixture, createFixture } from './db-fixture';

/** Migration 0037: breaker names and transformer windings. Up, down, up and every rule. PostgreSQL only. */
const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const migrations = resolve(__dirname, '..', '..', '..', 'db', 'migrations');
const sqlOf = (direction: 'up' | 'down') =>
  readFileSync(resolve(migrations, `0037_breaker_names_windings.${direction}.sql`), 'utf8');
const NEW_COLUMNS = ['breaker_name', 'primary_winding', 'secondary_winding'];

const columnsOf = async (c: Client) =>
  (
    await c.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'app' AND table_name = 'hierarchy_node' AND column_name = ANY($1)
        ORDER BY column_name`,
      [NEW_COLUMNS],
    )
  ).rows.map((r) => r.column_name as string);

describe('migration 0037 breaker names and windings: up / down / up', () => {
  let fixture: Fixture;
  let c: Client;
  let before: Record<string, unknown>[];

  const rows = async () =>
    (await c.query('SELECT * FROM app.hierarchy_node ORDER BY id')).rows as Record<
      string,
      unknown
    >[];
  const without = (list: Record<string, unknown>[]) =>
    list.map((r) =>
      Object.fromEntries(Object.entries(r).filter(([k]) => !NEW_COLUMNS.includes(k))),
    );
  const set = (id: string, column: string, value: string | null) =>
    c.query(`UPDATE app.hierarchy_node SET ${column} = $1 WHERE id = $2`, [value, id]);
  const refused = (id: string, column: string, value: string) =>
    expect(set(id, column, value)).rejects.toMatchObject({
      code: '23514',
      constraint: `hierarchy_node_${column}_check`,
    });

  beforeAll(async () => {
    // stop at 0036, so "up 1" adds 0037 and a later migration never changes what "down 1" removes
    const upTo36 = readdirSync(migrations).filter(
      (f) => f.endsWith('.up.sql') && Number(f.slice(0, 4)) <= 36,
    ).length;
    fixture = await createFixture(adminDsn, { migrateTo: upTo36 });
    c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    await c.query(`
      INSERT INTO app.hierarchy_node
        (site_id, id, parent_id, kind, name, device_id, is_total, sort_order, icon, rating_kv, rating_kva, supply_type, path, depth)
      VALUES
        ('s1', 'plant', NULL, 'site', 'Plant', NULL, false, 0, 'building', NULL, NULL, NULL, '/plant/', 0),
        ('s1', 'grid', 'plant', 'supply', 'Grid', NULL, false, 0, NULL, 11, NULL, 'utility', '/plant/grid/', 1),
        ('s1', 'tx', 'grid', 'transformer', 'TX', NULL, false, 0, NULL, 0.4, 1600, NULL, '/plant/grid/tx/', 2),
        ('s1', 'area', 'plant', 'area', 'Area', NULL, false, 1, 'process', NULL, NULL, NULL, '/plant/area/', 1),
        ('s1', 'feed', 'area', 'feeder', 'Feeder', NULL, false, 0, NULL, NULL, NULL, NULL, '/plant/area/feed/', 2),
        ('s1', 'm10', 'feed', 'meter', 'Meter', 'mtr-10', true, 0, 'pump', NULL, NULL, NULL, '/plant/area/feed/m10/', 3)`);
    before = await rows();
  });
  afterAll(async () => {
    await c?.end();
    await fixture?.drop();
  });

  it('up: every existing node keeps its values and has nothing entered', async () => {
    expect(await columnsOf(c)).toEqual([]);
    fixture.migrate('up', 1);
    const after = await rows();
    expect(after).toHaveLength(6);
    for (const r of after)
      expect(r).toMatchObject({
        breaker_name: null,
        primary_winding: null,
        secondary_winding: null,
      });
    expect(without(after)).toEqual(before);
  });

  it('takes a name of 1 to 16 characters on every kind, without outer blanks', async () => {
    for (const id of ['plant', 'grid', 'tx', 'area', 'feed', 'm10']) {
      await set(id, 'breaker_name', 'Q');
      await set(id, 'breaker_name', 'Q'.repeat(16));
      await set(id, 'breaker_name', null);
    }
    await set('area', 'breaker_name', 'Q 1');
    for (const bad of ['', ' ', '   ', ' Q1', 'Q1 ', 'Q'.repeat(17)])
      await refused('area', 'breaker_name', bad);
  });

  it('takes delta or star, each alone, on a transformer only', async () => {
    for (const column of ['primary_winding', 'secondary_winding']) {
      for (const value of ['delta', 'star']) await set('tx', column, value);
      await set('tx', column, null);
      for (const bad of ['wye', 'Delta', '']) await refused('tx', column, bad);
      for (const id of ['plant', 'grid', 'area', 'feed', 'm10']) await refused(id, column, 'star');
    }
  });

  it('the up file run a second time by hand is harmless and keeps what was entered', async () => {
    await set('tx', 'breaker_name', 'Q1');
    await set('tx', 'primary_winding', 'delta');
    await set('tx', 'secondary_winding', 'star');
    const entered = await rows();
    await c.query(sqlOf('up'));
    expect(await rows()).toEqual(entered);
    await refused('area', 'primary_winding', 'star'); // the checks are still there
  });

  it('down drops the three columns and keeps the nodes; up works again', async () => {
    fixture.migrate('down', 1);
    expect(await columnsOf(c)).toEqual([]);
    expect(await rows()).toEqual(before);
    await c.query(sqlOf('down')); // IF EXISTS: nothing left to drop is not an error
    fixture.migrate('up', 1);
    expect(await columnsOf(c)).toEqual(NEW_COLUMNS);
    expect((await rows()).find((r) => r.id === 'tx')).toMatchObject({
      breaker_name: null,
      primary_winding: null,
    });
    await set('tx', 'breaker_name', 'Q2');
  });
});

describe('migration 0037 in the full chain on an empty database', () => {
  let fixture: Fixture;
  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
  });
  afterAll(async () => {
    await fixture?.drop();
  });

  it('adds the three columns', async () => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      expect(await columnsOf(c)).toEqual(NEW_COLUMNS);
    } finally {
      await c.end();
    }
  });
});
