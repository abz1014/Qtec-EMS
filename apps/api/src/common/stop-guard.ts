import { ownClient } from '../db/pg-client';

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
  } catch {
    setTimeout(exit, graceMs).unref();
  } finally {
    void probe.end().catch(() => undefined);
  }
}
