import type { Readable } from 'node:stream';
import { isServerAnswer, ownClient } from '../db/pg-client';
import { installStdinShutdown } from './stdin-shutdown';

/**
 * A stop takes as long as it takes while the database answers: nothing is cut off. When it does not answer at the
 * moment of the stop, nothing more can be stored, and waiting for each statement to give up would only delay the stop
 * (the alarm engine alone would wait for one after the other): `exit` is then called after a short grace.
 *
 * Call it next to the normal shutdown, which usually ends first.
 */
export async function guardStop(
  databaseUrl: string,
  exit: () => void,
  { probeMs = 3000, graceMs = 3000 } = {},
): Promise<void> {
  // a connection of its own: a busy pool must not look like a dead database
  const probe = ownClient({
    connectionString: databaseUrl,
    connectionTimeoutMillis: probeMs,
    query_timeout: probeMs,
  });
  try {
    await probe.connect();
    await probe.query('SELECT 1');
  } catch (e) {
    // An error from the server is an answer ("too many clients", "starting up"): a running save may still be stored.
    if (isServerAnswer(e)) return;
    setTimeout(exit, graceMs).unref();
  } finally {
    void probe.end().catch(() => undefined);
  }
}

/**
 * Puts the guard next to every way the API is told to stop. Ctrl+C and SIGTERM are closed by Nest's own hooks; a
 * closed standard input (the Windows service host) is closed by `close`. Ctrl+Break (SIGBREAK) has no listener on
 * purpose: Nest does not close on it, and a listener of ours would keep the process running.
 */
export function installStops(stops: {
  signals: NodeJS.EventEmitter;
  env: NodeJS.ProcessEnv;
  stdin: Readable;
  guard: () => void;
  close: () => void;
}): void {
  for (const signal of ['SIGINT', 'SIGTERM']) stops.signals.once(signal, stops.guard);
  installStdinShutdown(stops.env, stops.stdin, () => {
    stops.guard();
    stops.close();
  });
}
