import { AppDbService } from '../src/app-db/app-db.service';
import { AuditRepository, UserRepository } from '../src/app-db/app.repositories';
import { MssqlAppDb } from '../src/app-db/mssql-app-db';
import { MssqlAppRepositories } from '../src/app-db/mssql-app.repositories';
import { MssqlSecurityRepository } from '../src/app-db/mssql-security.repositories';
import { PgAppRepositories } from '../src/app-db/pg-app.repositories';
import { PgSecurityRepository } from '../src/app-db/pg-security.repositories';
import { PASSWORD_HISTORY_KEEP, SecurityRepository } from '../src/app-db/security.repositories';
import { AppConfig } from '../src/config';
import { createFixture } from './db-fixture';
import { createMssqlFixture } from './mssql-fixture';

/**
 * Contract for app.password_history and app.login_attempt (migration 0014, B4.4): the same assertions run on every
 * engine. PostgreSQL always runs (DATABASE_URL); SQL Server runs with MSSQL_TEST_URL, and REQUIRE_MSSQL=1 makes a
 * missing URL fail. Each database is created at migration 0013, seeded with users and audit rows, then `up 1`.
 * The first test is the one-step round trip: `down 1` leaves the seeded users and audit rows unchanged.
 */
const pgAdminDsn = process.env.DATABASE_URL;
if (!pgAdminDsn) throw new Error('DATABASE_URL must be set for e2e tests');
const mssqlAdminDsn = process.env.MSSQL_TEST_URL;
if (!mssqlAdminDsn && process.env.REQUIRE_MSSQL === '1') {
  throw new Error('REQUIRE_MSSQL=1 but MSSQL_TEST_URL is not set');
}

interface Ctx {
  repo: SecurityRepository;
  users: UserRepository;
  audit: AuditRepository;
  migrate: (direction: 'up' | 'down', steps?: number) => void;
  /** Row count of a table of the app schema. */
  count: (table: string) => Promise<number>;
  teardown: () => Promise<void>;
}

interface Engine {
  name: string;
  setup: () => Promise<Ctx>;
}

const engines: Engine[] = [
  {
    name: 'postgres',
    setup: async () => {
      const fx = await createFixture(pgAdminDsn, { migrateTo: 13 });
      const db = new AppDbService({ databaseUrl: fx.dsn } as AppConfig);
      const app = new PgAppRepositories(db);
      return {
        repo: new PgSecurityRepository(db),
        users: app.users,
        audit: app.audit,
        migrate: fx.migrate,
        count: async (t) =>
          Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM ${t}`))[0]!.n),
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
          setup: async (): Promise<Ctx> => {
            const fx = await createMssqlFixture(mssqlAdminDsn, { migrateTo: 13 });
            const db = new MssqlAppDb(fx.dsn);
            const app = new MssqlAppRepositories(db);
            return {
              repo: new MssqlSecurityRepository(db),
              users: app.users,
              audit: app.audit,
              migrate: fx.migrate,
              count: async (t) =>
                Number((await db.query<{ n: number }>(`SELECT count(*) AS n FROM app.${t}`))[0]!.n),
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

describe.each(engines)('security repository contract: $name', ({ setup }) => {
  let c: Ctx;
  let userId: string;

  beforeAll(async () => {
    c = await setup();
    const u = await c.users.create({
      username: 'seed-admin',
      displayName: 'Seed',
      role: 'admin',
      passwordHash: 'seed-hash',
    });
    userId = u.id;
    await c.users.create({
      username: 'seed-viewer',
      displayName: 'Seed 2',
      role: 'viewer',
      passwordHash: 'seed-hash-2',
    });
    for (const action of ['login_ok', 'login_fail', 'password_change']) {
      await c.audit.record({
        action,
        actorId: userId,
        actorName: 'seed-admin',
        targetType: 'user',
        targetId: userId,
        ip: '10.0.0.1',
      });
    }
  });
  afterAll(async () => {
    await c?.teardown();
  });

  it('one-step round trip from 13: down 1 drops only the new tables and keeps users and audit rows', async () => {
    const before = {
      users: (await c.users.list()).map((x) => [x.id, x.username, x.passwordHash]),
      audit: await c.count('audit_event'),
    };
    await expect(c.repo.probeLoginAttempts()).rejects.toThrow(); // not migrated yet

    c.migrate('up', 1);
    await c.repo.probeLoginAttempts();
    await c.repo.addPasswordHash(userId, 'h-before-down');
    await c.repo.addLoginFailure('10.0.0.9', new Date());

    c.migrate('down', 1);
    await expect(c.repo.probeLoginAttempts()).rejects.toThrow();
    await expect(c.repo.recentPasswordHashes(userId, 3)).rejects.toThrow();
    expect((await c.users.list()).map((x) => [x.id, x.username, x.passwordHash])).toEqual(
      before.users,
    );
    expect(await c.count('audit_event')).toBe(before.audit);

    c.migrate('up', 1); // and up again: the tables are empty and usable
    await c.repo.probeLoginAttempts();
    expect(await c.repo.recentPasswordHashes(userId, 3)).toEqual([]);
    expect(await c.repo.listLoginFailures('10.0.0.9', new Date(0))).toEqual([]);
  });

  it('login failures: list since, per key, clear and purge', async () => {
    const t0 = Date.parse('2026-01-01T10:00:00Z');
    const at = (min: number) => new Date(t0 + min * 60_000);
    await c.repo.addLoginFailure('1.1.1.1', at(0));
    await c.repo.addLoginFailure('1.1.1.1', at(5));
    await c.repo.addLoginFailure('1.1.1.1', at(10));
    await c.repo.addLoginFailure('2.2.2.2', at(6));
    const all = await c.repo.listLoginFailures('1.1.1.1', at(-1));
    expect(all.map((d) => d.getTime())).toEqual([at(0), at(5), at(10)].map((d) => d.getTime()));
    const recent = await c.repo.listLoginFailures('1.1.1.1', at(5));
    expect(recent.map((d) => d.getTime())).toEqual([at(5), at(10)].map((d) => d.getTime()));
    expect(await c.repo.listLoginFailures('3.3.3.3', at(-1))).toEqual([]);

    expect(await c.repo.purgeLoginFailures(at(5))).toBe(1); // only the at(0) row is older
    expect(await c.repo.listLoginFailures('1.1.1.1', at(-1))).toHaveLength(2);

    await c.repo.clearLoginFailures('1.1.1.1');
    expect(await c.repo.listLoginFailures('1.1.1.1', at(-1))).toEqual([]);
    expect(await c.repo.listLoginFailures('2.2.2.2', at(-1))).toHaveLength(1); // another key is untouched
  });

  it('password history: newest first, limited, keeps only the newest rows per user', async () => {
    expect(await c.repo.recentPasswordHashes(userId, 5)).toEqual([]);
    for (let i = 1; i <= 3; i++) await c.repo.addPasswordHash(userId, `hash-${i}`);
    expect(await c.repo.recentPasswordHashes(userId, 5)).toEqual(['hash-3', 'hash-2', 'hash-1']);
    expect(await c.repo.recentPasswordHashes(userId, 2)).toEqual(['hash-3', 'hash-2']);

    const other = (await c.users.findByUsername('seed-viewer'))!.id;
    await c.repo.addPasswordHash(other, 'other-hash');
    for (let i = 4; i <= PASSWORD_HISTORY_KEEP + 5; i++) {
      await c.repo.addPasswordHash(userId, `hash-${i}`);
    }
    const kept = await c.repo.recentPasswordHashes(userId, 100);
    expect(kept).toHaveLength(PASSWORD_HISTORY_KEEP);
    expect(kept[0]).toBe(`hash-${PASSWORD_HISTORY_KEEP + 5}`);
    expect(kept).not.toContain('hash-1');
    expect(await c.repo.recentPasswordHashes(other, 5)).toEqual(['other-hash']);
  });
});
