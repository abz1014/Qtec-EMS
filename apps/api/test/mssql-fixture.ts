import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import sql from 'mssql';
import { parseSqlServerUrl } from '../src/app-db/mssql-app-db';
import { splitPassword } from './dsn-secret';

const repoRoot = resolve(__dirname, '..', '..', '..');

export interface MssqlFixture {
  /** sqlserver:// URL of the throwaway database for the least-privilege app login (ems_app_role). */
  dsn: string;
  /** sqlserver:// URL of the same database with the admin login (seeding that the app role may not do). */
  adminDsn: string;
  drop: () => Promise<void>;
  /** Runs apply-migrations.ps1 on this database with the admin login: `steps` 0 = all. Throws on failure. */
  migrate: (direction: 'up' | 'down', steps?: number) => void;
}

export interface MssqlFixtureOptions {
  /** Migrate only this many migrations (default: all). Later ones are applied with `migrate('up', 1)`. */
  migrateTo?: number;
}

const withDb = (dsn: string, user: string, password: string, db: string): string => {
  const u = new URL(dsn);
  u.username = user;
  u.password = encodeURIComponent(password);
  u.searchParams.set('database', db);
  return u.toString();
};

/**
 * Throwaway SQL Server database: created with the admin login in `adminDsn` (sa, database master),
 * RCSI + snapshot like bootstrap.sql, migrated with db/mssql/scripts/apply-migrations.ps1 (needs pwsh
 * and sqlcmd on PATH), seeded like the PG fixture. The returned DSN is a new login that is only a
 * member of ems_app_role, so the tests also prove the grants of migration 0008.
 */
export async function createMssqlFixture(
  adminDsn: string,
  opts: MssqlFixtureOptions = {},
): Promise<MssqlFixture> {
  const name = `ems_api_e2e_${randomBytes(4).toString('hex')}`;
  const login = `ems_app_${randomBytes(4).toString('hex')}`;
  const password = `Aa1!${randomBytes(12).toString('hex')}`;
  const admin = new sql.ConnectionPool(parseSqlServerUrl(adminDsn));
  await admin.connect();
  await admin.request().query(`CREATE DATABASE [${name}]`);
  await admin
    .request()
    .query(`ALTER DATABASE [${name}] SET READ_COMMITTED_SNAPSHOT ON WITH ROLLBACK IMMEDIATE`);
  await admin.request().query(`ALTER DATABASE [${name}] SET ALLOW_SNAPSHOT_ISOLATION ON`);

  const drop = async () => {
    await admin
      .request()
      .query(
        `IF DB_ID(N'${name}') IS NOT NULL BEGIN ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${name}]; END`,
      );
    await admin.request().query(`IF SUSER_ID(N'${login}') IS NOT NULL DROP LOGIN [${login}]`);
    await admin.close();
  };

  const win = process.platform === 'win32';
  const script = resolve(repoRoot, 'db', 'mssql', 'scripts', 'apply-migrations.ps1');
  const adminDbDsn = withDb(
    adminDsn,
    decodeURIComponent(new URL(adminDsn).username),
    decodeURIComponent(new URL(adminDsn).password),
    name,
  );
  // The password goes in the child's environment (the applier hands it to sqlcmd there), never in its arguments.
  const applierDsn = splitPassword(adminDbDsn);
  const applierEnv =
    applierDsn.password === undefined
      ? process.env
      : { ...process.env, SQLCMDPASSWORD: applierDsn.password };
  const applier = (direction: 'up' | 'down', steps: number) =>
    spawnSync(
      win ? 'powershell.exe' : 'pwsh',
      [
        '-NoProfile',
        '-NonInteractive',
        '-File',
        script,
        '-Dsn',
        applierDsn.dsn,
        '-Direction',
        direction,
        ...(steps > 0 ? ['-Steps', String(steps)] : []),
      ],
      { encoding: 'utf8', env: applierEnv },
    );
  const run = applier('up', opts.migrateTo ?? 0);
  if (run.status !== 0) {
    await drop();
    throw new Error(`apply-migrations.ps1 failed (${run.status}): ${run.stdout}\n${run.stderr}`);
  }

  const db = new sql.ConnectionPool({ ...parseSqlServerUrl(adminDsn), database: name });
  await db.connect();
  try {
    await db.request().query(`INSERT INTO dbo.site (id, name) VALUES ('s1', N'Test site')`);
    await db.request().query(
      `INSERT INTO dbo.device (id, site_id, name, template, unit_id, connection, enabled) VALUES
         ('mtr-10', 's1', N'Meter 10', 'generic', 10, N'tcp1', 1),
         ('mtr-11', 's1', N'Meter 11', 'generic', 11, N'tcp1', 0),
         ('empty-1', 's1', N'No tags', 'generic', 12, N'tcp1', 1)`,
    );
    await admin
      .request()
      .query(
        `CREATE LOGIN [${login}] WITH PASSWORD = N'${password}', DEFAULT_DATABASE = [${name}], CHECK_POLICY = OFF`,
      );
    await db
      .request()
      .query(
        `CREATE USER [${login}] FOR LOGIN [${login}]; ALTER ROLE ems_app_role ADD MEMBER [${login}];`,
      );
  } catch (err) {
    await db.close();
    await drop();
    throw err;
  }
  await db.close();
  return {
    dsn: withDb(adminDsn, login, password, name),
    adminDsn: adminDbDsn,
    drop,
    migrate: (direction, steps = 0) => {
      const r = applier(direction, steps);
      if (r.status !== 0) {
        throw new Error(`apply-migrations.ps1 ${direction} failed (${r.status}): ${r.stdout}
${r.stderr}`);
      }
    },
  };
}
