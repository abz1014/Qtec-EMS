/**
 * The e2e fixtures start the migration applier as a child process. Its arguments are visible to every
 * user of the process list, so they must never carry the database password. No database, no processes:
 * the drivers and spawn are stubbed and the password is made up.
 */
import { spawnSync } from 'node:child_process';
import { createFixture } from './db-fixture';
import { createMssqlFixture } from './mssql-fixture';

jest.mock('node:child_process', () => ({ spawnSync: jest.fn(() => ({ status: 0 })) }));
jest.mock('pg', () => ({
  Client: class {
    connect = async () => {};
    query = async () => ({ rows: [] });
    end = async () => {};
  },
}));
jest.mock('mssql', () => {
  const request = () => ({ query: async () => ({ recordset: [] }) });
  class ConnectionPool {
    connect = async () => this;
    request = request;
    close = async () => {};
  }
  return { __esModule: true, default: { ConnectionPool } };
});

const spawn = spawnSync as unknown as jest.Mock;
const PASSWORD = 'Made-Up:p@ss/w%rd';
const encoded = encodeURIComponent(PASSWORD);

function expectNoPasswordInArgs(envName: 'PGPASSWORD' | 'SQLCMDPASSWORD') {
  expect(spawn).toHaveBeenCalledTimes(2); // createFixture's `up`, then `migrate('down', 1)`
  for (const [command, args, options] of spawn.mock.calls) {
    const line = [command, ...args].join(' ');
    expect(line).not.toContain(PASSWORD);
    expect(line).not.toContain(encoded);
    expect(line).not.toContain('Made-Up');
    expect(options.env[envName]).toBe(PASSWORD);
  }
}

describe('database password and child process arguments', () => {
  beforeEach(() => spawn.mockClear());

  const realPlatform = process.platform;
  afterEach(() => Object.defineProperty(process, 'platform', { value: realPlatform }));

  // Both applier branches: apply-migrations.ps1 on Windows, apply-migrations.sh elsewhere.
  describe.each(['win32', 'linux'])('PostgreSQL fixture on %s', (platform) => {
    it.each([
      ['user information', `postgres://postgres:${encoded}@127.0.0.1:1/postgres?sslmode=disable`],
      ['query parameter', `postgres://postgres@127.0.0.1:1/postgres?password=${encoded}`],
    ])('keeps the password out of the arguments (password in the %s)', async (_where, dsn) => {
      Object.defineProperty(process, 'platform', { value: platform });
      const f = await createFixture(dsn);
      f.migrate('down', 1);
      await f.drop();
      expectNoPasswordInArgs('PGPASSWORD');
    });
  });

  it('SQL Server fixture', async () => {
    const f = await createMssqlFixture(`sqlserver://sa:${encoded}@127.0.0.1:1?database=master`);
    f.migrate('down', 1);
    await f.drop();
    expectNoPasswordInArgs('SQLCMDPASSWORD');
  });
});
