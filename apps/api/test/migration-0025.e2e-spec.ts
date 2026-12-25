import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { Fixture, createFixture } from './db-fixture';

const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/** Migration 0025 (F-2): the supply type of a supply node. up, down, up. PostgreSQL only (SQL Server is frozen at 15). */
describe('migration 0025 supply type: up / down / up', () => {
  let fixture: Fixture;
  const q = async <T extends object>(sql: string): Promise<T[]> => {
    const c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    try {
      return (await c.query(sql)).rows as T[];
    } finally {
      await c.end();
    }
  };
  const types = () =>
    q<{ id: string; supply_type: string | null }>(
      'SELECT id, supply_type FROM app.hierarchy_node ORDER BY id',
    );
  const node = (id: string, parent: string | null, kind: string, extra = '') =>
    q(
      `INSERT INTO app.hierarchy_node (site_id, id, parent_id, kind, name, sort_order, path, depth${extra ? ', supply_type' : ''})
       VALUES ('s1', '${id}', ${parent ? `'${parent}'` : 'NULL'}, '${kind}', '${id}', 0, '/${id}/', ${parent ? 1 : 0}${extra ? `, ${extra}` : ''})`,
    );

  beforeAll(async () => {
    const upTo24 = readdirSync(resolve(__dirname, '..', '..', '..', 'db', 'migrations')).filter(
      (f) => f.endsWith('.up.sql') && Number(f.slice(0, 4)) <= 24,
    ).length;
    fixture = await createFixture(adminDsn, { migrateTo: upTo24 });
    await node('plant', null, 'site');
    await node('grid', 'plant', 'supply');
    await node('area', 'plant', 'area');
  });
  afterAll(async () => {
    await fixture?.drop();
  });

  it('up: an existing supply becomes utility; other kinds stay without a type', async () => {
    fixture.migrate('up', 1);
    expect(await types()).toEqual([
      { id: 'area', supply_type: null },
      { id: 'grid', supply_type: 'utility' },
      { id: 'plant', supply_type: null },
    ]);
  });

  it('accepts utility, generator and solar on a supply only', async () => {
    await node('gen', 'plant', 'supply', "'generator'");
    await node('sun', 'plant', 'supply', "'solar'");
    await expect(node('bad1', 'plant', 'supply', "'wind'")).rejects.toThrow();
    await expect(node('bad2', 'plant', 'area', "'utility'")).rejects.toThrow();
  });

  it('down removes the column and keeps the nodes; up gives the supplies utility again', async () => {
    fixture.migrate('down', 1);
    expect(await q('SELECT id FROM app.hierarchy_node')).toHaveLength(5);
    await expect(types()).rejects.toThrow();
    fixture.migrate('up', 1);
    expect((await types()).find((t) => t.id === 'gen')?.supply_type).toBe('utility');
  });
});
