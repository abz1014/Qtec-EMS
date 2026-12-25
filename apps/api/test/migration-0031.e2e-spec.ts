import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { Fixture, createFixture } from './db-fixture';

/**
 * Migration 0031 (F-4): every site gets one utility connection and its contract MDI is copied as the sanctioned load;
 * the contract MDI setting stays as it was. Up, down and up on a filled and on an empty database. PostgreSQL only.
 */
const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

/** The migrations numbered below 0031, so "down 1" later never removes another one. */
const before = readdirSync(resolve(__dirname, '..', '..', '..', 'db', 'migrations')).filter(
  (f) => f.endsWith('.up.sql') && Number(f.slice(0, 4)) < 31,
).length;

const TABLES = ['utility_connection', 'utility_incomer', 'sanctioned_load', 'billing_period'];

async function open() {
  const fixture = await createFixture(adminDsn!, { migrateTo: before });
  const c = new Client({ connectionString: fixture.dsn });
  await c.connect();
  return { fixture, c };
}

const tables = async (c: Client) =>
  (
    await c.query(
      `SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'app' AND table_name = ANY($1)`,
      [TABLES],
    )
  ).rows[0].n;

const connections = async (c: Client) =>
  (
    await c.query(
      `SELECT u.site_id, u.name, u.billing_day, u.demand_combination, l.start_date, l.kw
         FROM app.utility_connection u LEFT JOIN app.sanctioned_load l ON l.connection_id = u.id
        ORDER BY u.site_id`,
    )
  ).rows;

describe('migration 0031 on a filled database', () => {
  let fixture: Fixture;
  let c: Client;
  const settings = async () =>
    (
      await c.query(
        'SELECT site_id, key, value, updated_at FROM app.site_setting ORDER BY site_id, key',
      )
    ).rows;

  beforeAll(async () => {
    ({ fixture, c } = await open());
    await c.query(
      `INSERT INTO site (id, name) VALUES ('s2', 'No contract MDI'), ('s3', 'Cleared contract MDI'), ('s3b', 'Negative')`,
    );
    await c.query(`INSERT INTO app.site_setting (site_id, key, value) VALUES
      ('s1', 'contract_mdi_kw', '{"v": 1100}'), ('s1', 'emission_factor_kg_per_kwh', '{"v": 0.4}'),
      ('s3', 'contract_mdi_kw', '{"v": null}'), ('s3b', 'contract_mdi_kw', '{"v": -5}')`);
    await c.query(`INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
      VALUES ('other-site', 's2', 'Other', 'generic', 1, 'tcp1', true)`);
  });
  afterAll(async () => {
    await c?.end();
    await fixture?.drop();
  });

  const expected = [
    {
      site_id: 's1',
      name: 'Utility connection',
      billing_day: null,
      demand_combination: 'coincident',
      start_date: null,
      kw: 1100,
    },
    {
      site_id: 's2',
      name: 'Utility connection',
      billing_day: null,
      demand_combination: 'coincident',
      start_date: null,
      kw: null,
    },
    {
      site_id: 's3',
      name: 'Utility connection',
      billing_day: null,
      demand_combination: 'coincident',
      start_date: null,
      kw: null,
    },
    {
      site_id: 's3b',
      name: 'Utility connection',
      billing_day: null,
      demand_combination: 'coincident',
      start_date: null,
      kw: null,
    },
  ];

  it('gives each site one connection, copies contract MDI 1100 and changes no setting', async () => {
    const old = await settings();
    fixture.migrate('up', 1);
    expect(await connections(c)).toEqual(expected);
    expect((await c.query('SELECT count(*)::int AS n FROM app.billing_period')).rows[0].n).toBe(0);
    expect(await settings()).toEqual(old);
  });

  it('gives a site added later its connection', async () => {
    await c.query(`INSERT INTO site (id, name) VALUES ('s4', 'Later')`);
    expect((await connections(c)).filter((r) => r.site_id === 's4')).toHaveLength(1);
  });

  it('refuses a bad billing day, demand choice, name, date and a meter of another site', async () => {
    const id = (await c.query(`SELECT id FROM app.utility_connection WHERE site_id = 's1'`))
      .rows[0]!.id as string;
    const set = (sql: string) =>
      c.query(`UPDATE app.utility_connection SET ${sql} WHERE id = $1`, [id]);
    await expect(set('billing_day = 0')).rejects.toThrow('billing_day_chk');
    await expect(set('billing_day = 32')).rejects.toThrow('billing_day_chk');
    await expect(set(`demand_combination = 'sum'`)).rejects.toThrow('demand_chk');
    await expect(
      c.query(
        `INSERT INTO app.utility_connection (id, site_id, name)
         VALUES (gen_random_uuid(), 's1', 'UTILITY CONNECTION')`,
      ),
    ).rejects.toThrow('name_uq');
    const date = () =>
      c.query(
        `INSERT INTO app.billing_period (connection_id, reading_date) VALUES ($1, '2027-01-05')`,
        [id],
      );
    await date();
    await expect(date()).rejects.toThrow('billing_period_pkey');
    await c.query('DELETE FROM app.billing_period');
    const assign = () =>
      c.query(
        `INSERT INTO app.utility_incomer (device_id, connection_id) VALUES ('other-site', $1)`,
        [id],
      );
    await expect(assign()).rejects.toMatchObject({
      code: '23514',
      constraint: 'utility_incomer_same_site',
    });
  });

  it('gives a new site its connection even for a role with no right to add one', async () => {
    // rights of this throwaway database only, and rolled back
    await c.query('BEGIN');
    await c.query('GRANT INSERT ON site TO ems_app_rw');
    await c.query('REVOKE INSERT ON app.utility_connection FROM ems_app_rw');
    await c.query('SET LOCAL ROLE ems_app_rw');
    await c.query(`INSERT INTO site (id, name) VALUES ('s6', 'By another role')`);
    const rows = await c.query(`SELECT 1 FROM app.utility_connection WHERE site_id = 's6'`);
    await c.query('ROLLBACK');
    expect(rows.rowCount).toBe(1);
  });

  it('keeps one value per start date and a meter on one connection only', async () => {
    const ids = (await c.query('SELECT id FROM app.utility_connection ORDER BY site_id')).rows;
    const load = (start: string | null, kw: number) =>
      c.query(
        `INSERT INTO app.sanctioned_load (id, connection_id, start_date, kw) VALUES (gen_random_uuid(), $1, $2, $3)`,
        [ids[0]!.id, start, kw],
      );
    await expect(load(null, 900)).rejects.toThrow();
    await expect(load('2027-01-01', 0)).rejects.toThrow();
    await expect(load('1999-12-31', 900)).rejects.toThrow();
    await expect(
      c.query(
        `INSERT INTO app.billing_period (connection_id, reading_date) VALUES ($1, '2101-01-01')`,
        [ids[0]!.id],
      ),
    ).rejects.toThrow();
    await load('2027-01-01', 1200);
    await expect(load('2027-01-01', 1300)).rejects.toThrow();
    const assign = (connection: string) =>
      c.query(`INSERT INTO app.utility_incomer (device_id, connection_id) VALUES ('mtr-10', $1)`, [
        connection,
      ]);
    await assign(ids[0]!.id);
    await expect(assign(ids[1]!.id)).rejects.toThrow();
  });

  it('down removes the tables and the trigger, up copies again', async () => {
    fixture.migrate('down', 1);
    expect(await tables(c)).toBe(0);
    await c.query(`INSERT INTO site (id, name) VALUES ('s5', 'While down')`);
    fixture.migrate('up', 1);
    expect(await tables(c)).toBe(TABLES.length);
    const rows = await connections(c);
    expect(rows.map((r) => [r.site_id, r.kw])).toEqual([
      ['s1', 1100],
      ['s2', null],
      ['s3', null],
      ['s3b', null],
      ['s4', null],
      ['s5', null],
    ]);
  });
});

describe('migration 0031 on an empty database', () => {
  let fixture: Fixture;
  let c: Client;

  beforeAll(async () => {
    ({ fixture, c } = await open());
    await c.query('DELETE FROM tag');
    await c.query('DELETE FROM device');
    await c.query('DELETE FROM site');
  });
  afterAll(async () => {
    await c?.end();
    await fixture?.drop();
  });

  it('up, down and up', async () => {
    fixture.migrate('up', 1);
    expect(await tables(c)).toBe(TABLES.length);
    expect(await connections(c)).toEqual([]);
    fixture.migrate('down', 1);
    expect(await tables(c)).toBe(0);
    fixture.migrate('up', 1);
    expect(await tables(c)).toBe(TABLES.length);
    expect(await connections(c)).toEqual([]);
  });
});
