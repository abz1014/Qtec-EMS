import { AppDbService } from '../src/app-db/app-db.service';
import { MssqlAppDb } from '../src/app-db/mssql-app-db';
import { MssqlSystemSettingRepository } from '../src/app-db/mssql-system-setting.repositories';
import { PgSystemSettingRepository } from '../src/app-db/pg-system-setting.repositories';
import { SystemSettingRepository } from '../src/app-db/system-setting.repositories';
import { AppConfig } from '../src/config';
import { createFixture } from './db-fixture';
import { createMssqlFixture } from './mssql-fixture';

/**
 * Contract for app.system_setting: the same assertions run on every engine. PostgreSQL always runs
 * (DATABASE_URL); SQL Server runs with MSSQL_TEST_URL, and REQUIRE_MSSQL=1 makes a missing URL fail.
 */
const pgAdminDsn = process.env.DATABASE_URL;
if (!pgAdminDsn) throw new Error('DATABASE_URL must be set for e2e tests');
const mssqlAdminDsn = process.env.MSSQL_TEST_URL;
if (!mssqlAdminDsn && process.env.REQUIRE_MSSQL === '1') {
  throw new Error('REQUIRE_MSSQL=1 but MSSQL_TEST_URL is not set');
}

interface Engine {
  name: string;
  setup: () => Promise<{ repo: SystemSettingRepository; teardown: () => Promise<void> }>;
}

const engines: Engine[] = [
  {
    name: 'postgres',
    setup: async () => {
      const fx = await createFixture(pgAdminDsn);
      const db = new AppDbService({ databaseUrl: fx.dsn } as AppConfig);
      return {
        repo: new PgSystemSettingRepository(db),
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
          setup: async () => {
            const fx = await createMssqlFixture(mssqlAdminDsn);
            const db = new MssqlAppDb(fx.dsn);
            return {
              repo: new MssqlSystemSettingRepository(db),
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

describe.each(engines)('system setting repository contract: $name', ({ setup }) => {
  let teardown: () => Promise<void>;
  let repo: SystemSettingRepository;

  beforeAll(async () => {
    const s = await setup();
    teardown = s.teardown;
    repo = s.repo;
  });
  afterAll(async () => {
    await teardown?.();
  });

  it('get of a missing key is undefined and list is empty', async () => {
    expect(await repo.get('alarm_retention_days')).toBeUndefined();
    expect(await repo.list()).toEqual([]);
  });

  it('put inserts then overwrites, recording updated_by and updated_at', async () => {
    const a = await repo.put('alarm_retention_days', { v: 730 }, 'actor-1');
    expect(a).toMatchObject({
      key: 'alarm_retention_days',
      value: { v: 730 },
      updatedBy: 'actor-1',
    });
    expect(a.updatedAt).toBeInstanceOf(Date);
    const b = await repo.put('alarm_retention_days', { v: 365 }, null);
    expect(b.value).toEqual({ v: 365 });
    expect(b.updatedBy).toBeNull();
    expect(b.updatedAt.getTime()).toBeGreaterThanOrEqual(a.updatedAt.getTime());
    expect((await repo.get('alarm_retention_days'))?.value).toEqual({ v: 365 });
  });

  it('JSON round-trips, including null inside the wrapper, arrays and unicode', async () => {
    await repo.put('weather_location', { v: null }, null);
    expect((await repo.get('weather_location'))?.value).toEqual({ v: null });
    const rich = { v: { name: 'ünï "q"', list: [1, 2.5, null, { n: true }], nested: { a: [] } } };
    await repo.put('tariff_doc', rich, null);
    expect((await repo.get('tariff_doc'))?.value).toEqual(rich);
    await repo.put('arr', [1, 'two', { three: 3 }], null);
    expect((await repo.get('arr'))?.value).toEqual([1, 'two', { three: 3 }]);
    expect((await repo.list()).map((r) => r.key)).toEqual([
      'alarm_retention_days',
      'arr',
      'tariff_doc',
      'weather_location',
    ]);
  });

  it('rejects bare scalars and null with a TypeError', async () => {
    for (const bad of [5, 'x', true, null, undefined]) {
      await expect(repo.put('bad', bad, null)).rejects.toThrow(TypeError);
    }
  });

  it('concurrent first writes of one key both succeed', async () => {
    await Promise.all([repo.put('race', { v: 1 }, null), repo.put('race', { v: 2 }, null)]);
    expect([1, 2]).toContain(((await repo.get('race'))?.value as { v: number }).v);
  });
  it('putMany stores all keys in one transaction, or none when the 3rd fails', async () => {
    await repo.putMany(
      [
        { key: 'pm_a', value: { v: 1 } },
        { key: 'pm_b', value: { v: 2 } },
      ],
      'actor-2',
    );
    expect((await repo.get('pm_a'))?.value).toEqual({ v: 1 });
    expect(await repo.get('pm_b')).toMatchObject({ value: { v: 2 }, updatedBy: 'actor-2' });
    const circular: Record<string, unknown> = {};
    circular['self'] = circular; // JSON.stringify throws while the 3rd key is written, after two writes
    await expect(
      repo.putMany(
        [
          { key: 'pm_a', value: { v: 10 } },
          { key: 'pm_c', value: { v: 3 } },
          { key: 'pm_d', value: circular },
        ],
        null,
      ),
    ).rejects.toThrow();
    expect((await repo.get('pm_a'))?.value).toEqual({ v: 1 });
    expect(await repo.get('pm_c')).toBeUndefined();
    await expect(repo.putMany([{ key: 'pm_e', value: 5 }], null)).rejects.toThrow(TypeError);
  });
});
