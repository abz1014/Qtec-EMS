import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, CSRF_VALUE } from '@qtech-ems/contracts';
import { ChildProcess, spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { createApp } from '../src/app.factory';
import { Fixture, createFixture } from './db-fixture';
import { saveVersion, type Send } from './tariff-save';

/**
 * The demo seed script beside rate changes in the web page (F-6, T1): both take the same tariff lock. The script runs
 * as a child process on a throwaway database. It is paused where a test needs it by a trigger that waits for a lock
 * the test holds. Needs a built API (pnpm -r build), as the script itself does.
 */
const adminDsn = process.env.DATABASE_URL;
if (!adminDsn) throw new Error('DATABASE_URL must be set for e2e tests');

const script = resolve(__dirname, '..', '..', '..', 'tools', 'demo', 'seed-demo-story.mjs');
const GATE = 4_411;
/** Before the seed reads or writes the tariff (its events are written just before). */
const BEFORE_TARIFF = 'event';
/** After the seed has read and written the tariff (its audit row is the last write), before it commits. */
const AFTER_TARIFF = 'app.audit_event';
/** After the commit, while the script is still running: the energy it then computes. */
const AFTER_COMMIT = 'energy_1m';
/** The API's lock for tariff writes. */
const TARIFF_LOCK = `hashtextextended('tariff_version', 0)`;

const rates = (offPeak: number) => ({
  schemaVersion: 1,
  currency: 'PKR',
  peakWindows: [],
  peakRatePerKwh: null,
  offPeakRatePerKwh: offPeak,
  mdiRatePerKw: null,
  fixedChargePerMonth: null,
});

describe('demo seed beside tariff changes (PostgreSQL)', () => {
  let fixture: Fixture;
  let app: NestFastifyApplication;
  let db: Client;
  const seeds: ChildProcess[] = [];

  const send: Send = async (method, url, body) => {
    const res = await app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      headers: {
        [CSRF_HEADER]: CSRF_VALUE,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
  };
  const stored = async () => {
    const r = await db.query(
      'SELECT effective_from, rates FROM app.tariff_version ORDER BY effective_from ASC NULLS FIRST',
    );
    return r.rows.map((v) => Number(v.rates.offPeakRatePerKwh));
  };
  const seededSites = async () =>
    (await db.query(`SELECT 1 FROM site WHERE id = 'demo-plant'`)).rowCount;

  /** Start the script; `done` gives its exit code and everything it printed. */
  const seed = (...args: string[]) => {
    const dsn = new URL(fixture.dsn);
    const child = spawn(
      process.execPath,
      [script, '--confirm-db', dsn.pathname.slice(1), '--days', '7', ...args],
      { env: { ...process.env, DATABASE_URL: fixture.dsn }, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    seeds.push(child);
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const done = new Promise<{ code: number | null; out: string }>((ok) =>
      child.on('close', (code) => ok({ code, out })),
    );
    return { child, done };
  };

  const until = async (what: () => Promise<boolean>) => {
    for (let i = 0; i < 1200; i += 1) {
      if (await what()) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('the seed script did not get there');
  };
  /** Make the script wait when it first writes `table`; returns how to let it go on. */
  const gate = async (table: string) => {
    await db.query(`SELECT pg_advisory_lock(${GATE})`);
    // the audit log gets the web page's rows too: only the script's own row waits
    const each =
      table === AFTER_TARIFF ? `ROW WHEN (NEW.actor_name = 'seed-demo-story')` : `STATEMENT`;
    await db.query(
      `CREATE TRIGGER seed_gate BEFORE INSERT ON ${table} FOR EACH ${each} EXECUTE FUNCTION seed_gate()`,
    );
    let open = false;
    const release = async () => {
      if (open) return;
      open = true;
      await db.query(`SELECT pg_advisory_unlock(${GATE})`);
    };
    const reached = () =>
      until(async () => {
        const r = await db.query(
          `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = ${GATE} AND NOT granted
             AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
        );
        return r.rowCount! > 0;
      });
    const remove = async () => {
      await release();
      await db.query(`DROP TRIGGER IF EXISTS seed_gate ON ${table}`);
    };
    return { reached, release, remove };
  };
  /** Whether `p` is still waiting after a while: a save that needs the lock the seed holds. */
  const stillWaiting = async (p: Promise<unknown>) => {
    const waiting = Symbol();
    return (
      (await Promise.race([p, new Promise((r) => setTimeout(() => r(waiting), 1500))])) === waiting
    );
  };
  /** One version, `offPeak`, and nothing else; no demo site. */
  const reset = async (offPeak: number | null) => {
    await db.query('DELETE FROM app.tariff_version');
    await db.query(`DELETE FROM app.system_setting WHERE key = 'tariff_doc'`);
    if (offPeak !== null) {
      const r = await saveVersion(send, { tariff: rates(offPeak) });
      expect([r.status, r.body.message]).toEqual([201, undefined]);
    }
  };

  beforeAll(async () => {
    fixture = await createFixture(adminDsn);
    db = new Client({ connectionString: fixture.dsn });
    await db.connect();
    // no background job may write energy and stop at a gate in the script's place
    await db.query(
      `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`,
    );
    // one site in the database, the demo's: the tariff preview does not work with two (known, not this change)
    await db.query('DELETE FROM tag');
    await db.query('DELETE FROM device');
    await db.query('DELETE FROM site');
    await db.query(
      `CREATE FUNCTION seed_gate() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN PERFORM pg_advisory_xact_lock_shared(${GATE}); RETURN NEW; END $$`,
    );
    app = await createApp({
      databaseUrl: fixture.dsn,
      host: '127.0.0.1',
      port: 0,
      allowRemote: false,
      auth: 'off',
      liveUrl: undefined,
      weatherEnabled: false,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterEach(async () => {
    for (const s of seeds.splice(0)) if (s.exitCode === null) s.kill();
  });

  afterAll(async () => {
    await app?.close();
    await db?.end();
    await fixture?.drop();
  });

  it('a seed that stops half way leaves the rates as they were and no lock behind', async () => {
    await reset(null);
    const g = await gate(AFTER_TARIFF);
    try {
      const run = seed();
      await g.reached();
      run.child.kill();
      await run.done;
      await g.release();
      // the database notices the lost connection and rolls back; the save then goes through
      expect((await saveVersion(send, { tariff: rates(31) })).status).toBe(201);
      expect(await stored()).toEqual([31]);
      expect(await seededSites()).toBe(0);
    } finally {
      await g.remove();
    }
  });

  it('seed first: a save in the web page waits for it and is refused as out of date', async () => {
    await reset(10);
    const g = await gate(AFTER_TARIFF);
    try {
      const run = seed('--overwrite-tariff');
      await g.reached();
      const change = { effectiveFrom: '2030-01-01', tariff: rates(32) };
      const save = saveVersion(send, change);
      expect(await stillWaiting(save)).toBe(true);
      await g.release();
      expect((await run.done).code).toBe(0);
      expect((await save).status).toBe(409);
      // the seed's rates are stored, and the change can be made again on top of them
      expect((await stored()).length).toBe(1);
      expect((await saveVersion(send, change)).status).toBe(201);
      expect((await stored())[1]).toBe(32);
    } finally {
      await g.remove();
    }
  });

  it('save first: rates added while the seed writes its data are counted again and not overwritten', async () => {
    await reset(10);
    const g = await gate(BEFORE_TARIFF);
    try {
      const run = seed('--overwrite-tariff');
      await g.reached();
      expect(
        (await saveVersion(send, { effectiveFrom: '2030-01-01', tariff: rates(32) })).status,
      ).toBe(201);
      await g.release();
      const end = await run.done;
      expect(end.code).not.toBe(0);
      expect(end.out).toContain('--overwrite-tariff refused: this database has 2 tariff versions');
      expect(await stored()).toEqual([10, 32]);
    } finally {
      await g.remove();
    }
  });

  it('save first: first rates saved while the seed writes its data are kept', async () => {
    await reset(null);
    const g = await gate(BEFORE_TARIFF);
    try {
      const run = seed();
      await g.reached();
      expect((await saveVersion(send, { tariff: rates(33) })).status).toBe(201);
      await g.release();
      const end = await run.done;
      expect(end.code).toBe(0);
      expect(end.out).toContain('A different tariff already exists in this database and is kept');
      expect(await stored()).toEqual([33]);
    } finally {
      await g.remove();
    }
  });

  it('the versions are counted after the lock is taken, not before', async () => {
    await reset(10);
    await db.query(`SELECT pg_advisory_lock(${TARIFF_LOCK})`);
    let locked = true;
    try {
      const run = seed('--overwrite-tariff');
      await until(async () => {
        const r = await db.query(
          `SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
             AND wait_event = 'advisory' AND query LIKE '%tariff_version%'`,
        );
        return r.rowCount! > 0;
      });
      // committed while the script waits for the lock
      await db.query(
        `INSERT INTO app.tariff_version (id, effective_from, rates, created_at, created_by, updated_at, updated_by)
         VALUES (gen_random_uuid(), '2030-01-01', $1::jsonb, now(), 'test', now(), 'test')`,
        [JSON.stringify(rates(32))],
      );
      await db.query(`SELECT pg_advisory_unlock(${TARIFF_LOCK})`);
      locked = false;
      const end = await run.done;
      expect(end.code).not.toBe(0);
      expect(end.out).toContain('--overwrite-tariff refused: this database has 2 tariff versions');
      expect(await stored()).toEqual([10, 32]);
    } finally {
      if (locked) await db.query(`SELECT pg_advisory_unlock(${TARIFF_LOCK})`);
    }
  });

  it('the lock is free again while the script goes on after its commit', async () => {
    await reset(10);
    const g = await gate(AFTER_COMMIT);
    try {
      const run = seed('--overwrite-tariff');
      await g.reached();
      expect(run.child.exitCode).toBeNull();
      const free = await db.query(`SELECT pg_try_advisory_lock(${TARIFF_LOCK}) AS ok`);
      expect(free.rows[0].ok).toBe(true);
      await db.query(`SELECT pg_advisory_unlock(${TARIFF_LOCK})`);
      expect(
        (await saveVersion(send, { effectiveFrom: '2030-01-01', tariff: rates(32) })).status,
      ).toBe(201);
      await g.release();
      expect((await run.done).code).toBe(0);
      expect((await stored())[1]).toBe(32);
    } finally {
      await g.remove();
    }
  });

  it('two seed runs at once: the second writes nothing', async () => {
    await reset(null);
    const g = await gate(AFTER_TARIFF);
    try {
      const first = seed();
      await g.reached();
      const second = await seed('--overwrite-tariff').done;
      expect(second.code).not.toBe(0);
      expect(second.out).toContain('another copy of this script is running');
      await g.release();
      expect((await first.done).code).toBe(0);
      expect((await stored()).length).toBe(1);
    } finally {
      await g.remove();
    }
  });
});
