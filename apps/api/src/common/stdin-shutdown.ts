import type { Readable } from 'node:stream';

/**
 * Windows service hosting (D-1). A Windows service cannot send SIGTERM to a child process, so the
 * `apihost` wrapper starts the API with a pipe on standard input and, to stop it, closes the pipe.
 * When `API_EXIT_ON_STDIN_CLOSE=1`, the end of standard input starts the normal graceful shutdown
 * (the same one a SIGTERM starts: the alarm engine finishes its write-behind flush, the pools close).
 * Without the variable nothing is listened to, so a console run and the tests are unchanged.
 *
 * Returns true when the listener was installed.
 */
export function installStdinShutdown(
  env: NodeJS.ProcessEnv,
  stdin: Readable,
  shutdown: () => void,
): boolean {
  if (env.API_EXIT_ON_STDIN_CLOSE !== '1') return false;
  let called = false;
  const once = (): void => {
    if (called) return;
    called = true;
    shutdown();
  };
  stdin.on('end', once);
  stdin.on('close', once);
  stdin.on('error', once);
  // resume: switch the stream to flowing mode so 'end' is emitted; the data itself is ignored
  stdin.resume();
  return true;
}
