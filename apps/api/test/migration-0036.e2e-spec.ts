import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { Fixture, createFixture } from './db-fixture';

/** Migration 0036 (F-11, R5-1): the links of replaced meters. Up, down, up and every rule. PostgreSQL only. */
const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const T1 = '2027-03-12T10:30:00Z';
const T2 = '2027-03-12T10:50:00Z';

describe('migration 0036 meter replacement', () => {
  let fixture: Fixture;
  let c: Client;

  beforeAll(async () => {
    // stop at 0036, so a later migration never changes what "down 1" removes
    const upTo36 = readdirSync(resolve(__dirname, '..', '..', '..', 'db', 'migrations')).filter(
      (f) => f.endsWith('.up.sql') && Number(f.slice(0, 4)) <= 36,
    ).length;
    fixture = await createFixture(adminDsn, { migrateTo: upTo36 });
    c = new Client({ connectionString: fixture.dsn });
    await c.connect();
    await c.query(`INSERT INTO site (id, name) VALUES ('s2', 'Other site')`);
    await c.query(`INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
      SELECT x.id, x.site, x.id, 'generic', x.unit, 'tcp1', true
        FROM (VALUES ('a', 's1', 1), ('b', 's1', 2), ('c', 's1', 3), ('d', 's1', 4), ('far', 's2', 5), ('far2', 's2', 6))
             x(id, site, unit)`);
  });
  afterAll(async () => {
    await c?.end();
    await fixture?.drop();
  });
  beforeEach(async () => {
    await c.query('DELETE FROM app.meter_replacement');
  });

  const insert = (over: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = {
      site_id: 's1',
      node_id: 'n1',
      old_device_id: 'a',
      new_device_id: 'b',
      old_end_at: T1,
      new_start_at: T2,
      ...over,
    };
    const cols = Object.keys(row);
    return c.query(
      `INSERT INTO app.meter_replacement (id, ${cols.join(', ')})
       VALUES (gen_random_uuid(), ${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      Object.values(row),
    );
  };
  const refused = (over: Record<string, unknown>, constraint: string) =>
    expect(insert(over)).rejects.toMatchObject({ constraint });
  const undo = () =>
    c.query(`UPDATE app.meter_replacement SET undone_at = now(), undone_by = 'u1'`);

  it('takes a full row, and touching times', async () => {
    await insert({
      old_final_kwh: 5004,
      new_first_kwh: 0,
      old_ct_ratio: '400/5',
      old_pt_ratio: '1',
      new_ct_ratio: '600/5',
      new_pt_ratio: '1',
      new_serial: 'SN-1',
      note: 'changed outside peak hours',
      created_by: 'u1',
    });
    await insert({ node_id: 'n2', old_device_id: 'c', new_device_id: 'd', new_start_at: T1 });
  });

  it.each([
    ['the same meter twice', { new_device_id: 'a' }, 'meter_replacement_two_meters_chk'],
    [
      'a new start before the old end',
      { new_start_at: '2027-03-12T10:29:00Z' },
      'meter_replacement_order_chk',
    ],
    [
      'seconds in the old end',
      { old_end_at: '2027-03-12T10:30:30Z' },
      'meter_replacement_minute_chk',
    ],
    [
      'a fraction in the new start',
      { new_start_at: '2027-03-12T10:50:00.5Z' },
      'meter_replacement_minute_chk',
    ],
    [
      'no end at all',
      { old_end_at: 'infinity', new_start_at: 'infinity' },
      'meter_replacement_minute_chk',
    ],
    ['a negative old reading', { old_final_kwh: -1 }, 'meter_replacement_kwh_chk'],
    ['a new reading that is no number', { new_first_kwh: 'NaN' }, 'meter_replacement_kwh_chk'],
    ['an empty node', { node_id: '' }, 'meter_replacement_text_chk'],
    ['an endless note', { note: 'x'.repeat(501) }, 'meter_replacement_text_chk'],
    ['a name of who undid without a time', { undone_by: 'u1' }, 'meter_replacement_undone_chk'],
    ['a new meter of another site', { new_device_id: 'far' }, 'meter_replacement_same_site'],
    ['an old meter of another site', { old_device_id: 'far' }, 'meter_replacement_same_site'],
    ['meters of another site than the link', { site_id: 's2' }, 'meter_replacement_same_site'],
    [
      'a meter that does not exist',
      { new_device_id: 'nobody' },
      'meter_replacement_new_device_id_fkey',
    ],
  ])('refuses %s', async (_name, over, constraint) => {
    await refused(over, constraint);
  });

  it('lets a meter be old once and new once, among links that are not undone', async () => {
    await insert();
    await refused({ node_id: 'n2', new_device_id: 'c' }, 'meter_replacement_old_uq');
    await refused({ node_id: 'n2', old_device_id: 'c' }, 'meter_replacement_new_uq');
    await undo();
    await insert({ new_device_id: 'c' });
    await insert({ node_id: 'n2', old_device_id: 'd', new_device_id: 'b' });
  });

  const undoOf = (oldId: string) =>
    c.query(
      `UPDATE app.meter_replacement SET undone_at = now(), undone_by = 'u1'
        WHERE old_device_id = $1 AND undone_at IS NULL`,
      [oldId],
    );

  /** A second link of the same day, later than the first. */
  const later = (oldId: string, newId: string, node = 'n1') => ({
    node_id: node,
    old_device_id: oldId,
    new_device_id: newId,
    old_end_at: T2,
    new_start_at: T2,
  });

  it('lets one place hold one chain only', async () => {
    await insert();
    // the chain of n1 cannot go on, or start earlier, at another node
    await refused(later('b', 'c', 'n2'), 'meter_replacement_one_place');
    await refused(
      { node_id: 'n2', old_device_id: 'c', new_device_id: 'a', old_end_at: T1, new_start_at: T1 },
      'meter_replacement_one_place',
    );
    // nor can n1 take a second, unrelated chain
    await refused(later('c', 'd'), 'meter_replacement_one_place');
    await insert(later('c', 'd', 'n2'));
    await insert(later('b', 'empty-1'));
    // once undone, a link holds no place
    await undoOf('b');
    await undoOf('a');
    await undoOf('c');
    await insert(later('c', 'd'));
  });

  it('undoes only the newest link of a chain', async () => {
    await insert();
    await insert(later('b', 'c'));
    await expect(undoOf('a')).rejects.toMatchObject({
      constraint: 'meter_replacement_newest_first',
    });
    await undoOf('b');
    await undoOf('a');
  });

  it('can still undo after a meter moved to another site', async () => {
    await insert();
    await c.query(`UPDATE device SET site_id = 's2' WHERE id = 'b'`);
    try {
      await undoOf('a');
      await refused({}, 'meter_replacement_same_site');
    } finally {
      await c.query(`UPDATE device SET site_id = 's1' WHERE id = 'b'`);
    }
  });

  it('keeps what an undo needs, all of it optional', async () => {
    await insert({
      old_retired_at_before: T1,
      old_retired_by_before: 'u1',
      new_node_before: JSON.stringify({ id: 'n2', name: 'Spare' }),
      bill_connection_before: '00000000-0000-4000-8000-000000000009',
      place_device_before: 'b',
      new_bill_connection_before: '00000000-0000-4000-8000-000000000008',
      old_retired_set_at_before: T2,
    });
    const [r] = (
      await c.query(
        `SELECT count(*)::int AS n FROM pg_attribute
          WHERE attrelid = 'app.meter_replacement'::regclass AND attname LIKE '%\\_before'
            AND NOT attnotnull AND col_description(attrelid, attnum) IS NOT NULL`,
      )
    ).rows;
    expect(r.n).toBe(7);
  });

  it.each(['REPEATABLE READ', 'SERIALIZABLE'])(
    'refuses to save or undo in %s, where writers do not see each other',
    async (level) => {
      await insert();
      for (const write of [() => insert({ node_id: 'n2', old_device_id: 'c' }), undo]) {
        await c.query(`BEGIN ISOLATION LEVEL ${level}`);
        try {
          await expect(write()).rejects.toMatchObject({
            code: '25000',
            message: 'save or undo a replacement in READ COMMITTED',
          });
        } finally {
          await c.query('ROLLBACK');
        }
      }
    },
  );

  it('stops the walk on a loop that is stored already', async () => {
    await c.query('ALTER TABLE app.meter_replacement DISABLE TRIGGER meter_replacement_check');
    try {
      await insert();
      await insert({ old_device_id: 'b', new_device_id: 'a', old_end_at: T2, new_start_at: T2 });
    } finally {
      await c.query('ALTER TABLE app.meter_replacement ENABLE TRIGGER meter_replacement_check');
    }
    await c.query(`SET statement_timeout = '5s'`);
    try {
      await refused({ old_device_id: 'c', new_device_id: 'a' }, 'meter_replacement_loop');
    } finally {
      await c.query('RESET statement_timeout');
    }
  });

  it('keeps the parts of a chain in time order, in either order of saving', async () => {
    await insert();
    // b started 10:50, so it cannot end before that
    const early = { old_device_id: 'b', new_device_id: 'c', old_end_at: T1, new_start_at: T1 };
    await refused(early, 'meter_replacement_chain_order');
    await insert({ ...early, old_end_at: T2, new_start_at: T2 });
    await c.query('DELETE FROM app.meter_replacement');
    await insert({ old_device_id: 'b', new_device_id: 'c', old_end_at: T1, new_start_at: T1 });
    await refused({}, 'meter_replacement_chain_order');
  });

  it('refuses a chain that closes on itself, and an undo cannot be taken back', async () => {
    await insert();
    const back = { old_device_id: 'b', new_device_id: 'a', old_end_at: T2, new_start_at: T2 };
    await refused(back, 'meter_replacement_loop');
    await insert({ ...back, new_device_id: 'c' });
    await refused({ ...back, old_device_id: 'c' }, 'meter_replacement_loop');
    await c.query('DELETE FROM app.meter_replacement');
    await insert();
    await undo();
    await insert(back);
    await expect(
      c.query(
        `UPDATE app.meter_replacement SET undone_at = NULL, undone_by = NULL WHERE old_device_id = 'a'`,
      ),
    ).rejects.toMatchObject({ constraint: 'meter_replacement_undone_final' });
  });

  it('two writers at once cannot close a loop', async () => {
    const other = new Client({ connectionString: fixture.dsn });
    await other.connect();
    try {
      await c.query('BEGIN');
      await insert();
      const second = other.query(
        `INSERT INTO app.meter_replacement (id, site_id, node_id, old_device_id, new_device_id, old_end_at, new_start_at)
         VALUES (gen_random_uuid(), 's1', 'n1', 'b', 'a', $1, $1)`,
        [T2],
      );
      const outcome = expect(second).rejects.toMatchObject({
        constraint: 'meter_replacement_loop',
      });
      await new Promise((r) => setTimeout(r, 300));
      await c.query('COMMIT');
      await outcome;
    } finally {
      await other.end();
    }
  });

  it('the application role reads, adds and undoes, and changes or deletes nothing else', async () => {
    const [r] = (
      await c.query(
        `SELECT has_table_privilege('ems_app_rw', 'app.meter_replacement', 'SELECT') AS s,
                has_table_privilege('ems_app_rw', 'app.meter_replacement', 'INSERT') AS i,
                has_table_privilege('ems_app_rw', 'app.meter_replacement', 'UPDATE') AS u,
                has_table_privilege('ems_app_rw', 'app.meter_replacement', 'DELETE') AS d`,
      )
    ).rows;
    expect(r).toEqual({ s: true, i: true, u: false, d: false });
    await c.query('BEGIN');
    try {
      await c.query('SET LOCAL ROLE ems_app_rw');
      await insert();
      for (const change of [
        `old_end_at = old_end_at - interval '1 minute'`,
        `new_start_at = new_start_at + interval '1 minute'`,
        'old_final_kwh = 1',
        'new_first_kwh = 1',
        `created_by = 'other'`,
        `old_device_id = 'c'`,
        `new_device_id = 'c'`,
        'DELETE',
      ]) {
        await c.query('SAVEPOINT s');
        await expect(
          c.query(
            change === 'DELETE'
              ? 'DELETE FROM app.meter_replacement'
              : `UPDATE app.meter_replacement SET ${change}`,
          ),
        ).rejects.toMatchObject({ code: '42501' });
        await c.query('ROLLBACK TO SAVEPOINT s');
      }
      expect((await undo()).rowCount).toBe(1);
    } finally {
      await c.query('ROLLBACK');
    }
  });

  it('keeps an undone link as it is: its stamp cannot be changed or taken away', async () => {
    await insert();
    await c.query('BEGIN');
    try {
      await c.query('SET LOCAL ROLE ems_app_rw');
      await undo();
      for (const change of [
        `undone_at = '1999-01-01'`,
        `undone_at = 'infinity'`,
        `undone_by = 'other'`,
        'undone_at = NULL, undone_by = NULL',
      ]) {
        await c.query('SAVEPOINT s');
        await expect(c.query(`UPDATE app.meter_replacement SET ${change}`)).rejects.toMatchObject({
          code: '23514',
          constraint: 'meter_replacement_undone_final',
        });
        await c.query('ROLLBACK TO SAVEPOINT s');
      }
    } finally {
      await c.query('ROLLBACK');
    }
  });

  it.each(['infinity', '-infinity'])('refuses an undo stamped %s', async (stamp) => {
    await insert();
    await expect(
      c.query(`UPDATE app.meter_replacement SET undone_at = $1`, [stamp]),
    ).rejects.toMatchObject({ constraint: 'meter_replacement_undone_chk' });
  });

  it('still lets a meter change site and be deleted with its links, undone ones too', async () => {
    await insert();
    await undo();
    await insert(later('c', 'd', 'n2'));
    await c.query('BEGIN');
    try {
      await c.query(`UPDATE device SET site_id = 's2' WHERE id IN ('b', 'd')`);
      await c.query(`DELETE FROM device WHERE id IN ('b', 'd')`);
      const left = await c.query('SELECT 1 FROM app.meter_replacement');
      expect(left.rowCount).toBe(0);
    } finally {
      await c.query('ROLLBACK');
    }
  });

  it('lets the application role update no column but the undo stamp', async () => {
    await insert();
    const columns = (
      await c.query(
        `SELECT attname FROM pg_attribute
          WHERE attrelid = 'app.meter_replacement'::regclass AND attnum > 0 AND NOT attisdropped
            AND attname NOT IN ('undone_at', 'undone_by')`,
      )
    ).rows.map((r) => r.attname as string);
    expect(columns.length).toBeGreaterThan(20);
    await c.query('BEGIN');
    try {
      await c.query('SET LOCAL ROLE ems_app_rw');
      for (const column of columns) {
        await c.query('SAVEPOINT s');
        await expect(
          c.query(`UPDATE app.meter_replacement SET ${column} = ${column}`),
        ).rejects.toMatchObject({ code: '42501' });
        await c.query('ROLLBACK TO SAVEPOINT s');
      }
    } finally {
      await c.query('ROLLBACK');
    }
  });

  it('keeps places of two sites apart even with the same node id', async () => {
    await insert();
    await insert({ site_id: 's2', old_device_id: 'far', new_device_id: 'far2' });
  });

  it.each([
    ['old_ct_ratio', 40],
    ['old_pt_ratio', 40],
    ['new_ct_ratio', 40],
    ['new_pt_ratio', 40],
    ['new_serial', 80],
  ])('limits %s to %i characters', async (column, length) => {
    await refused({ [column]: 'x'.repeat(length + 1) }, 'meter_replacement_text_chk');
    await insert({ [column]: 'x'.repeat(length) });
  });

  it('refuses a new start alone that is infinite', async () => {
    await refused({ new_start_at: 'infinity' }, 'meter_replacement_minute_chk');
  });

  it('down drops the table and the check function, up works again', async () => {
    const there = async () =>
      (
        await c.query(
          `SELECT to_regclass('app.meter_replacement') IS NOT NULL AS t,
                  to_regprocedure('app.meter_replacement_check()') IS NOT NULL AS f`,
        )
      ).rows[0];
    await insert();
    fixture.migrate('down', 1);
    expect(await there()).toEqual({ t: false, f: false });
    fixture.migrate('up', 1);
    expect(await there()).toEqual({ t: true, f: true });
    await insert();
  });
});
