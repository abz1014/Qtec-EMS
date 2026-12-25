/**
 * Every PostgreSQL client the API holds on to comes from here. `pool.query` needs no help, but a client that is taken
 * out of a pool, or made for one job, has no 'error' listener: a line that breaks between two statements then ends the
 * whole process. The listener here only keeps it up; the running statement, or the next one, tells the caller.
 */
import { Client, DatabaseError, type ClientConfig, type Pool, type PoolClient } from 'pg';

/**
 * The longest the API waits for the answer to one statement of its pools. The server's `statement_timeout` is shorter,
 * so only a line that has gone silent reaches this limit: the server cannot end a statement over such a line.
 */
export const QUERY_TIMEOUT_MS = 15_000;

const listen = (): void => undefined;

export interface CheckedOut {
  client: PoolClient;
  /** Back to the pool, or out of it when `discard` is an error or true. */
  release(...discard: [(Error | boolean)?]): void;
}

export async function checkOut(pool: Pool): Promise<CheckedOut> {
  const client = await pool.connect();
  client.on('error', listen);
  return {
    client,
    release: (...discard) => {
      client.release(...discard);
      client.off('error', listen); // after: the pool has its own listener on the client again
    },
  };
}

/** A client of its own, outside every pool. */
export function ownClient(config: ClientConfig): Client {
  const client = new Client(config);
  client.on('error', listen);
  return client;
}

/** Whether the statement got no answer in time: the next one on this client would only wait behind it. */
export function isUnanswered(e: unknown): boolean {
  return (e as Error | undefined)?.message === 'Query read timeout';
}

/** Whether the server itself sent this error: the line to it works, even if it refused what was asked. */
export function isServerAnswer(e: unknown): boolean {
  return e instanceof DatabaseError;
}
