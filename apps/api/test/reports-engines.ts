import sql from 'mssql';
import { AlarmInstanceRepository, AlarmRuleRepository } from '../src/app-db/alarm.repositories';
import { AppDbService } from '../src/app-db/app-db.service';
import { AuditRepository, UserRepository } from '../src/app-db/app.repositories';
import { KpiRepository } from '../src/app-db/kpi.repositories';
import { MssqlAlarmRepositories } from '../src/app-db/mssql-alarm.repositories';
import { MssqlAppDb } from '../src/app-db/mssql-app-db';
import { MssqlAppRepositories } from '../src/app-db/mssql-app.repositories';
import { MssqlKpiRepository } from '../src/app-db/mssql-kpi.repositories';
import { MssqlReportRunRepository } from '../src/app-db/mssql-reports.repositories';
import { MssqlSecurityRepository } from '../src/app-db/mssql-security.repositories';
import { PgAlarmRepositories } from '../src/app-db/pg-alarm.repositories';
import { PgAppRepositories } from '../src/app-db/pg-app.repositories';
import { PgKpiRepository } from '../src/app-db/pg-kpi.repositories';
import { PgReportRunRepository } from '../src/app-db/pg-reports.repositories';
import { PgSecurityRepository } from '../src/app-db/pg-security.repositories';
import { ReportRunRepository } from '../src/app-db/reports.repositories';
import { SecurityRepository } from '../src/app-db/security.repositories';
import { AppConfig } from '../src/config';
import { createFixture } from './db-fixture';
import { createMssqlFixture } from './mssql-fixture';

/**
 * Engines shared by the B5.2 specs (migration 0015): PostgreSQL always runs (DATABASE_URL); SQL Server runs with
 * MSSQL_TEST_URL, and REQUIRE_MSSQL=1 (api-ci job app-mssql) makes a missing URL fail instead of skip.
 */
const pgAdminDsn = process.env.DATABASE_URL;
if (!pgAdminDsn) throw new Error('DATABASE_URL must be set for e2e tests');
const mssqlAdminDsn = process.env.MSSQL_TEST_URL;
if (!mssqlAdminDsn && process.env.REQUIRE_MSSQL === '1') {
  throw new Error('REQUIRE_MSSQL=1 but MSSQL_TEST_URL is not set');
}

export interface ReportsCtx {
  runs: ReportRunRepository;
  kpi: KpiRepository;
  security: SecurityRepository;
  users: UserRepository;
  audit: AuditRepository;
  rules: AlarmRuleRepository;
  instances: AlarmInstanceRepository;
  migrate: (direction: 'up' | 'down', steps?: number) => void;
  /** Row count of a table of the app schema. */
  count: (table: string) => Promise<number>;
  /** Every row of a table of the app schema as JSON text, ordered by the first column (a snapshot). */
  dump: (table: string) => Promise<string>;
  /** Whether a table of the app schema exists. */
  tableExists: (table: string) => Promise<boolean>;
  /** Removes a user row directly (there is no repository method), so the FK action runs. */
  removeUser: (id: string) => Promise<void>;
  /** A raw INSERT of the given columns (the constraint tests bypass the repositories). */
  insertRaw: (table: string, row: Record<string, unknown>) => Promise<void>;
  /** Sets file_bytes with a raw UPDATE (bypasses the repository's size assert). */
  setFileBytesRaw: (id: string, bytes: Buffer) => Promise<void>;
  /** Rows of report_run requested before `cutoff`, counted directly. */
  countRunsBefore: (cutoff: Date) => Promise<number>;
  /** The SQL text of every `query` since the last `clearQueries`. */
  queryTexts: () => string[];
  clearQueries: () => void;
  teardown: () => Promise<void>;
}

export interface ReportsEngine {
  name: string;
  setup: (opts?: { migrateTo?: number }) => Promise<ReportsCtx>;
}

export const reportsEngines: ReportsEngine[] = [
  {
    name: 'postgres',
    setup: async (opts) => {
      const fx = await createFixture(pgAdminDsn!, opts);
      const db = new AppDbService({ databaseUrl: fx.dsn } as AppConfig);
      const texts: string[] = [];
      const origQuery = db.query.bind(db);
      db.query = ((text: string, params?: unknown[]) => {
        texts.push(text);
        return origQuery(text, params);
      }) as typeof db.query;
      const app = new PgAppRepositories(db);
      const alarms = new PgAlarmRepositories(db);
      return {
        runs: new PgReportRunRepository(db),
        kpi: new PgKpiRepository(db),
        security: new PgSecurityRepository(db),
        users: app.users,
        audit: app.audit,
        rules: alarms.rules,
        instances: alarms.instances,
        migrate: fx.migrate,
        count: async (t) =>
          Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM ${t}`))[0]!.n),
        dump: async (t) => JSON.stringify(await db.query(`SELECT * FROM ${t} ORDER BY 1, 2, 3`)),
        tableExists: async (t) =>
          (
            await db.query(
              `SELECT 1 FROM information_schema.tables WHERE table_schema = 'app' AND table_name = $1`,
              [t],
            )
          ).length > 0,
        removeUser: async (id) => {
          await db.execute('DELETE FROM app_user WHERE id = $1', [id]);
        },
        insertRaw: async (t, row) => {
          const cols = Object.keys(row);
          await db.execute(
            `INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`,
            Object.values(row),
          );
        },
        setFileBytesRaw: async (id, bytes) => {
          await db.execute('UPDATE report_run SET file_bytes = $2 WHERE id = $1', [id, bytes]);
        },
        countRunsBefore: async (cutoff) =>
          Number(
            (
              await db.query<{ n: string }>(
                'SELECT count(*) AS n FROM report_run WHERE requested_at < $1',
                [cutoff],
              )
            )[0]!.n,
          ),
        queryTexts: () => [...texts],
        clearQueries: () => {
          texts.splice(0);
        },
        teardown: async () => {
          await db.onModuleDestroy();
          await fx.drop();
        },
      };
    },
  },
  ...(mssqlAdminDsn
    ? [
        {
          name: 'mssql',
          setup: async (opts?: { migrateTo?: number }): Promise<ReportsCtx> => {
            const fx = await createMssqlFixture(mssqlAdminDsn, opts);
            const db = new MssqlAppDb(fx.dsn);
            const texts: string[] = [];
            const origQuery = db.query.bind(db);
            db.query = ((text: string, params?: never[]) => {
              texts.push(text);
              return origQuery(text, params);
            }) as typeof db.query;
            const app = new MssqlAppRepositories(db);
            const alarms = new MssqlAlarmRepositories(db);
            return {
              runs: new MssqlReportRunRepository(db),
              kpi: new MssqlKpiRepository(db),
              security: new MssqlSecurityRepository(db),
              users: app.users,
              audit: app.audit,
              rules: alarms.rules,
              instances: alarms.instances,
              migrate: fx.migrate,
              count: async (t) =>
                Number((await db.query<{ n: number }>(`SELECT count(*) AS n FROM app.${t}`))[0]!.n),
              dump: async (t) =>
                JSON.stringify(await db.query(`SELECT * FROM app.${t} ORDER BY 1, 2, 3`)),
              tableExists: async (t) =>
                (
                  await db.query(
                    `SELECT 1 AS x FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = 'app' AND TABLE_NAME = @p1`,
                    [t],
                  )
                ).length > 0,
              removeUser: async (id) => {
                await db.execute('DELETE FROM app.app_user WHERE id = @p1', [id]);
              },
              insertRaw: async (t, row) => {
                const cols = Object.keys(row);
                await db.execute(
                  `INSERT INTO app.${t} ([${cols.join('], [')}]) VALUES (${cols.map((_, i) => `@p${i + 1}`).join(', ')})`,
                  Object.values(row) as never[],
                );
              },
              setFileBytesRaw: async (id, bytes) => {
                await db.execute('UPDATE app.report_run SET file_bytes = @p2 WHERE id = @p1', [
                  id,
                  { type: () => sql.VarBinary(sql.MAX), value: bytes },
                ]);
              },
              countRunsBefore: async (cutoff) =>
                Number(
                  (
                    await db.query<{ n: number }>(
                      'SELECT count(*) AS n FROM app.report_run WHERE requested_at < @p1',
                      [cutoff],
                    )
                  )[0]!.n,
                ),
              queryTexts: () => [...texts],
              clearQueries: () => {
                texts.splice(0);
              },
              teardown: async () => {
                await db.onModuleDestroy();
                await fx.drop();
              },
            };
          },
        },
      ]
    : []),
];

let seq = 0;
/** A fresh run id (a uuid, so it fits `uuid` and `char(36)`). */
export const newRunId = (): string => {
  seq += 1;
  return `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
};
