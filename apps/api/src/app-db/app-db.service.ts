import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool, QueryResultRow } from 'pg';
import { AppConfig } from '../config';
import { APP_CONFIG } from '../db/db.service';

/**
 * Small write pool for the API-owned `app` schema (users, sessions, settings, audit, ...).
 * Same login and DATABASE_URL as the read-only history pool; no extra secrets. Only repositories
 * use it, never services. search_path is pinned to `app` so unqualified names cannot touch history.
 */
@Injectable()
export class AppDbService implements OnModuleDestroy {
  private readonly logger = new Logger(AppDbService.name);
  private readonly pool: Pool;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.pool = new Pool({
      connectionString: config.databaseUrl,
      max: 3,
      connectionTimeoutMillis: 3000,
      idleTimeoutMillis: 30000,
      statement_timeout: 10000,
      application_name: 'qtech-ems-api-app',
      options: '-c search_path=app',
    });
    this.pool.on('error', (err) => this.logger.warn(`idle pg client error: ${err.message}`));
  }

  /** Run a statement; returns the rows (empty for DML without RETURNING). */
  async query<T extends QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.pool.query<T>(text, params);
    return res.rows;
  }

  /** Run a DML statement and return the number of affected rows. */
  async execute(text: string, params: unknown[] = []): Promise<number> {
    const res = await this.pool.query(text, params);
    return res.rowCount ?? 0;
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
