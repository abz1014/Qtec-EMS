import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { splitPassword } from './dsn-secret';

const repoRoot = resolve(__dirname, '..', '..', '..');

function withDatabase(dsn: string, db: string): string {
  const u = new URL(dsn);
  u.pathname = `/${db}`;
  return u.toString();
}

export interface Fixture {
  dsn: string;
  drop: () => Promise<void>;
  /** Runs apply-migrations on this database: `steps` 0 = all pending (up) or all applied (down). Throws on failure. */
  migrate: (direction: 'up' | 'down', steps?: number) => void;
}

export interface FixtureOptions {
  /** Migrate only this many migrations (default: all). Later ones are applied with `migrate('up', 1)`. */
  migrateTo?: number;
}

/**
 * Runs the versioned applier (`up` or `down`, at most `steps` files when steps > 0). The password goes in
 * the child's environment (PGPASSWORD), never in its arguments.
 */
function applyMigrations(fullDsn: string, direction: 'up' | 'down', steps: number) {
  const { dsn, password } = splitPassword(fullDsn);
  const env = password === undefined ? process.env : { ...process.env, PGPASSWORD: password };
  const win = process.platform === 'win32';
  const script = resolve(
    repoRoot,
    'db',
    'scripts',
    win ? 'apply-migrations.ps1' : 'apply-migrations.sh',
  );
  return win
    ? spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-File',
          script,
          '-Dsn',
          dsn,
          '-Direction',
          direction,
          ...(steps > 0 ? ['-Steps', String(steps)] : []),
        ],
        { encoding: 'utf8', env },
      )
    : spawnSync('bash', [script, dsn, direction, ...(steps > 0 ? [String(steps)] : [])], {
        encoding: 'utf8',
        env,
      });
}

/** Create a throwaway database on the server DATABASE_URL points at, migrate and seed it. */
export async function createFixture(adminDsn: string, opts: FixtureOptions = {}): Promise<Fixture> {
  const name = `ems_api_e2e_${randomBytes(4).toString('hex')}`;
  const admin = new Client({ connectionString: adminDsn });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const dsn = withDatabase(adminDsn, name);

  const run = applyMigrations(dsn, 'up', opts.migrateTo ?? 0);
  if (run.status !== 0) {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
    throw new Error(`apply-migrations failed (${run.status}): ${run.stdout}\n${run.stderr}`);
  }

  const c = new Client({ connectionString: dsn });
  await c.connect();
  await c.query(`INSERT INTO site (id, name) VALUES ('s1', 'Test site')`);
  await c.query(
    `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled) VALUES
       ('mtr-10', 's1', 'Meter 10', 'generic', 10, 'tcp1', true),
       ('mtr-11', 's1', 'Meter 11', 'generic', 11, 'tcp1', false),
       ('empty-1', 's1', 'No tags', 'generic', 12, 'tcp1', true)`,
  );
  await c.query(
    `INSERT INTO tag (device_id, key, unit, is_counter, meta) VALUES
       ('mtr-10', 'p_total', 'W', false, '{"register": 100}'),
       ('mtr-10', 'e_import', 'Wh', true, '{}'),
       ('mtr-11', 'p_total', NULL, false, '{}')`,
  );
  await c.end();

  return {
    dsn,
    migrate: (direction, steps = 0) => {
      const r = applyMigrations(dsn, direction, steps);
      if (r.status !== 0) {
        throw new Error(`apply-migrations ${direction} failed (${r.status}): ${r.stdout}
${r.stderr}`);
      }
    },
    drop: async () => {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}
