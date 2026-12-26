import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool, QueryResultRow } from 'pg';
import { AppConfig } from '../config';
import { checkOut, isUnanswered, QUERY_TIMEOUT_MS } from '../db/pg-client';
import { poolQuery } from '../db/query-cancel';
import { APP_CONFIG } from '../db/db.service';

/** Statement executor bound to one transaction. */
export interface AppTx {
  query<T extends QueryResultRow>(text: string, params?: unknown[]): Promise<T[]>;
  execute(text: string, params?: unknown[]): Promise<number>;
}

/** How long a request waits for one of the pool's connections before it fails. */
export const APP_POOL_WAIT_MS = 3000;

/**
 * Small write pool for the API-owned `app` schema (users, sessions, settings, audit, ...).
 * Same login and DATABASE_URL as the read-only history pool; no extra secrets. Only repositories
 * use it, never services. search_path is pinned to `app` so unqualified names cannot touch history.
 */
@Injectable()
export class AppDbService implements OnModuleDestroy {
  private readonly logger = new Logger(AppDbService.name);
  private readonly pool: Pool;
  private readonly dsn: string;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.dsn = config.databaseUrl;
    this.pool = new Pool({
      connectionString: config.databaseUrl,
      max: 3,
      connectionTimeoutMillis: APP_POOL_WAIT_MS,
      idleTimeoutMillis: 30000,
      statement_timeout: 10000,
      query_timeout: QUERY_TIMEOUT_MS,
      // over a silent line the server never hears that a transaction was given up: it must end it (and its locks) itself
      idle_in_transaction_session_timeout: QUERY_TIMEOUT_MS,
      application_name: 'qtech-ems-api-app',
      options: '-c search_path=app',
    });
    this.pool.on('error', (err) => this.logger.warn(`idle pg client error: ${err.message}`));
  }

  /** Run a statement; returns the rows (empty for DML without RETURNING). */
  async query<T extends QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
    const res = await poolQuery<T>(this.pool, this.dsn, text, params);
    return res.rows;
  }

  /** Run a DML statement and return the number of affected rows. */
  async execute(text: string, params: unknown[] = []): Promise<number> {
    const res = await this.pool.query(text, params);
    return res.rowCount ?? 0;
  }

  /**
   * Run `fn` inside one transaction on a dedicated connection (COMMIT on success, ROLLBACK when it
   * throws). The callback gets a client-bound executor with the same query/execute shape.
   */
  async transaction<R>(fn: (tx: AppTx) => Promise<R>): Promise<R> {
    const { client, release } = await checkOut(this.pool);
    const tx: AppTx = {
      query: async <T extends QueryResultRow>(text: string, params: unknown[] = []) =>
        (await client.query<T>(text, params)).rows,
      execute: async (text, params = []) => (await client.query(text, params)).rowCount ?? 0,
    };
    let broken = false;
    try {
      await client.query('BEGIN');
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      // A refused save leaves a healthy connection, which goes back to the pool. It is dropped when the statement
      // had no answer (the server then rolls back by itself) or when ROLLBACK fails, as on a broken connection.
      broken =
        isUnanswered(err) ||
        (await client.query('ROLLBACK').then(
          () => false,
          () => true,
        ));
      throw err;
    } finally {
      release(broken);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
