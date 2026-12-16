import { PassThrough } from 'node:stream';
import { installStdinShutdown } from './stdin-shutdown';

describe('installStdinShutdown', () => {
  it('does nothing unless API_EXIT_ON_STDIN_CLOSE=1', () => {
    const stdin = new PassThrough();
    const shutdown = jest.fn();
    expect(installStdinShutdown({}, stdin, shutdown)).toBe(false);
    expect(installStdinShutdown({ API_EXIT_ON_STDIN_CLOSE: '0' }, stdin, shutdown)).toBe(false);
    stdin.end();
    expect(shutdown).not.toHaveBeenCalled();
  });

  it('starts the shutdown once when standard input is closed', async () => {
    const stdin = new PassThrough();
    const shutdown = jest.fn();
    expect(installStdinShutdown({ API_EXIT_ON_STDIN_CLOSE: '1' }, stdin, shutdown)).toBe(true);
    stdin.write('ignored data');
    expect(shutdown).not.toHaveBeenCalled();
    stdin.end();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(shutdown).toHaveBeenCalledTimes(1); // 'end' and 'close' both fire; only one shutdown
  });

  it('starts the shutdown when the pipe breaks', async () => {
    const stdin = new PassThrough();
    const shutdown = jest.fn();
    installStdinShutdown({ API_EXIT_ON_STDIN_CLOSE: '1' }, stdin, shutdown);
    stdin.destroy(new Error('broken pipe'));
    await new Promise((r) => setImmediate(r));
    expect(shutdown).toHaveBeenCalledTimes(1);
  });
});
