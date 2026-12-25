/** main.ts: what it hands to the stop wiring. Everything that would start a server is replaced. */
import { guardStop, installStops } from '../src/common/stop-guard';

jest.mock('../src/common/stop-guard', () => ({ guardStop: jest.fn(), installStops: jest.fn() }));
jest.mock('../src/config', () => ({
  loadConfig: () => ({ databaseUrl: 'postgres://the-database', auth: 'on', host: 'h', port: 0 }),
  redactDsn: (dsn: string) => dsn,
}));
jest.mock('../src/auth/startup', () => ({ assertRemoteReady: jest.fn() }));
jest.mock('../src/app.factory', () => ({
  createLogger: () => ({ error: jest.fn() }),
  createApp: async () => ({ init: jest.fn(), listen: jest.fn(), close: jest.fn() }),
}));

describe('main', () => {
  it('guards a stop with the database it serves, and ends the process', async () => {
    await import('../src/main');
    await new Promise((r) => setImmediate(r));
    const [{ guard }] = jest.mocked(installStops).mock.calls[0]!;
    guard();
    expect(guardStop).toHaveBeenCalledWith('postgres://the-database', expect.any(Function));
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    jest.mocked(guardStop).mock.calls[0]![1]();
    expect(exit).toHaveBeenCalledWith(0);
    exit.mockRestore();
  });
});
