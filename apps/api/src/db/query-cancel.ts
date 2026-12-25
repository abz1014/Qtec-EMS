/**
 * Cancels the database queries of an aborted job (B5.4e: a report preview over 10 s, a run past its 60 s). A job
 * runs its work inside `withQuerySignal(signal, fn)`; every query the database services start inside it
 * (`DbService`, `AppDbService`, `MssqlAppDb`) is cancelled at the server when the signal aborts, not only
 * abandoned. Outside such a scope nothing changes: a query goes through the pool as before.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, QueryResult, QueryResultRow } from 'pg';
import { checkOut, ownClient } from './pg-client';

const scope = new AsyncLocalStorage<AbortSignal>();

/** Runs `fn`; the queries it starts (also in awaited callees) stop when `signal` aborts. */
export function withQuerySignal<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  return scope.run(signal, fn);
}

/** The signal of the surrounding job, if any. */
export function currentQuerySignal(): AbortSignal | undefined {
  return scope.getStore();
}

export class QueryCancelled extends Error {
  constructor() {
    super('The query was cancelled');
    this.name = 'QueryCancelled';
  }
}

/** Cancels the running statement of a backend from a one-off connection (the pool may be fully busy). */
export async function cancelBackend(dsn: string, pid: number): Promise<void> {
  const c = ownClient({
    connectionString: dsn,
    connectionTimeoutMillis: 3000,
    query_timeout: 3000,
  });
  try {
    await c.connect();
    await c.query('SELECT pg_cancel_backend($1)', [pid]);
  } catch {
    // best effort: the statement limit of the pool stops it anyway
  } finally {
    await c.end().catch(() => undefined);
  }
}

/**
 * `pool.query` that honours the surrounding job's signal: on abort the backend's statement is cancelled and the
 * connection is dropped (never reused, so a late cancel cannot hit the next statement).
 */
export async function poolQuery<T extends QueryResultRow>(
  pool: Pool,
  dsn: string,
  text: string,
  params: unknown[],
): Promise<QueryResult<T>> {
  const signal = scope.getStore();
  if (!signal) return pool.query<T>(text, params);
  if (signal.aborted) throw new QueryCancelled();
  const { client, release } = await checkOut(pool);
  if (signal.aborted) {
    // aborted while waiting for a connection: send nothing
    release();
    throw new QueryCancelled();
  }
  let cancel: Promise<void> | undefined;
  const onAbort = (): void => {
    cancel = cancelBackend(dsn, (client as unknown as { processID: number }).processID);
  };
  signal.addEventListener('abort', onAbort, { once: true });
  let failed: Error | undefined;
  try {
    return await client.query<T>(text, params);
  } catch (e) {
    failed = e as Error;
    throw e;
  } finally {
    signal.removeEventListener('abort', onAbort);
    // The cancel finishes before the connection is ended, so it can never hit another backend that reused the pid.
    if (cancel) await cancel;
    // after a failed statement the connection is dropped, as `pool.query` does: it may be a dead one
    release(failed ?? cancel !== undefined);
  }
}
