import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool, QueryResultRow } from 'pg';
import { QUERY_TIMEOUT_MS } from './pg-client';
import { poolQuery } from './query-cancel';
import { AppConfig } from '../config';

export const APP_CONFIG = 'APP_CONFIG';

/** Thin wrapper over a small pg Pool. Sessions are forced read-only; all queries are parameterised. */
@Injectable()
export class DbService implements OnModuleDestroy {
  private readonly logger = new Logger(DbService.name);
  private readonly pool: Pool;
  private readonly dsn: string;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.dsn = config.databaseUrl;
    this.pool = new Pool({
      connectionString: config.databaseUrl,
      max: 5,
      connectionTimeoutMillis: 3000,
      idleTimeoutMillis: 30000,
      statement_timeout: 10000,
      // The limit above is the server's: it cannot end a read on a line that has gone silent. This one is ours: the
      // connection is dropped and its place in the pool is free again (also when the API stops).
      query_timeout: QUERY_TIMEOUT_MS,
      application_name: 'qtech-ems-api',
      // Defence in depth on top of a read-only role.
      options: '-c default_transaction_read_only=on',
    });
    // An idle client erroring (e.g. server restart) must not crash the process.
    this.pool.on('error', (err) => this.logger.warn(`idle pg client error: ${err.message}`));
  }

  async query<T extends QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
    const res = await poolQuery<T>(this.pool, this.dsn, text, params);
    return res.rows;
  }

  async ping(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch (err) {
      this.logger.warn(`database ping failed: ${(err as Error).message}`);
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
