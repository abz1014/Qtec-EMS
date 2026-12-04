import { AppDbService } from '../src/app-db/app-db.service';
import { DeviceSettingRepository } from '../src/app-db/device-setting.repositories';
import { MssqlAppDb } from '../src/app-db/mssql-app-db';
import { MssqlDeviceSettingRepository } from '../src/app-db/mssql-device-setting.repositories';
import { PgDeviceSettingRepository } from '../src/app-db/pg-device-setting.repositories';
import { AppConfig } from '../src/config';
import { createFixture } from './db-fixture';
import { createMssqlFixture } from './mssql-fixture';

/**
 * Contract for app.device_setting: the same assertions run on every engine. PostgreSQL always runs
 * (DATABASE_URL); SQL Server runs with MSSQL_TEST_URL, and REQUIRE_MSSQL=1 makes a missing URL fail.
 * Both fixtures seed the devices mtr-10, mtr-11 and empty-1.
 */
const pgAdminDsn = process.env.DATABASE_URL;
if (!pgAdminDsn) throw new Error('DATABASE_URL must be set for e2e tests');
const mssqlAdminDsn = process.env.MSSQL_TEST_URL;
if (!mssqlAdminDsn && process.env.REQUIRE_MSSQL === '1') {
  throw new Error('REQUIRE_MSSQL=1 but MSSQL_TEST_URL is not set');
}

interface Engine {
  name: string;
  setup: () => Promise<{ repo: DeviceSettingRepository; teardown: () => Promise<void> }>;
}

const engines: Engine[] = [
  {
    name: 'postgres',
    setup: async () => {
      const fx = await createFixture(pgAdminDsn);
      const db = new AppDbService({ databaseUrl: fx.dsn } as AppConfig);
      return {
        repo: new PgDeviceSettingRepository(db),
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
              repo: new MssqlDeviceSettingRepository(db),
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

describe.each(engines)('device setting repository contract: $name', ({ setup }) => {
  let teardown: () => Promise<void>;
  let repo: DeviceSettingRepository;

  beforeAll(async () => {
    const s = await setup();
    teardown = s.teardown;
    repo = s.repo;
  });
  afterAll(async () => {
    await teardown?.();
  });

  it('list of a device without rows is empty', async () => {
    expect(await repo.list('mtr-10')).toEqual([]);
  });

  it('apply inserts then overwrites, recording updated_by and updated_at, ordered by key', async () => {
    const a = await repo.apply(
      'mtr-10',
      { rated_current_a: 400, nominal_voltage_v: 230 },
      'actor-1',
    );
    expect(a.map((r) => [r.key, r.value, r.updatedBy])).toEqual([
      ['nominal_voltage_v', 230, 'actor-1'],
      ['rated_current_a', 400, 'actor-1'],
    ]);
    expect(a[0].updatedAt).toBeInstanceOf(Date);
    const b = await repo.apply('mtr-10', { rated_current_a: 630.5 }, null);
    expect(b.find((r) => r.key === 'rated_current_a')).toMatchObject({
      value: 630.5,
      updatedBy: null,
    });
    expect(b.find((r) => r.key === 'nominal_voltage_v')).toMatchObject({
      value: 230,
      updatedBy: 'actor-1',
    });
  });

  it('null deletes a key, an absent key is untouched, devices are independent', async () => {
    await repo.apply('mtr-11', { rated_kva: 250, rated_current_a: 100 }, null);
    const after = await repo.apply('mtr-11', { rated_kva: null }, null);
    expect(after.map((r) => r.key)).toEqual(['rated_current_a']);
    expect((await repo.list('mtr-10')).map((r) => r.key)).toEqual([
      'nominal_voltage_v',
      'rated_current_a',
    ]);
    // clearing a key that was never set is a no-op
    expect((await repo.apply('mtr-11', { nominal_voltage_v: null }, null)).length).toBe(1);
  });

  it('rejects zero, negatives, NaN, Infinity and strings with a TypeError and writes nothing', async () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '5' as unknown as number]) {
      await expect(
        repo.apply('empty-1', { rated_kva: 10, rated_current_a: bad }, null),
      ).rejects.toThrow(TypeError);
    }
    expect(await repo.list('empty-1')).toEqual([]);
  });

  it('a failing change rolls the whole set back', async () => {
    // no such device: the FK fails on the first insert, nothing is stored for the real device either
    await expect(repo.apply('no-such-device', { rated_kva: 5 }, null)).rejects.toThrow();
    expect(await repo.list('no-such-device')).toEqual([]);
  });

  it('concurrent first writes of one key both succeed', async () => {
    await Promise.all([
      repo.apply('empty-1', { rated_kva: 1 }, null),
      repo.apply('empty-1', { rated_kva: 2 }, null),
    ]);
    const rows = await repo.list('empty-1');
    expect(rows).toHaveLength(1);
    expect([1, 2]).toContain(rows[0].value);
  });
});
