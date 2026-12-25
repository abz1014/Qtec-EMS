/**
 * The database side of the rule preview: a pool of its own (2 connections) so a preview can never take connections
 * from the shared pool that serves every other request, and jobs that run read-only statements with a limit and can
 * be stopped (the client left, or a sibling statement failed). Only db services import `pg`.
 */
import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import type { AppConfig } from '../config';
import { APP_CONFIG } from './db.service';
import { checkOut, isUnanswered, ownClient, QUERY_TIMEOUT_MS } from './pg-client';

export interface PreviewStatement {
  sql: string;
  values: unknown[];
}

/** The job was stopped on purpose (client gone, or a sibling statement failed). */
export class PreviewAborted extends Error {
  constructor() {
    super('The preview was cancelled');
  }
}

/** The statements of one preview. `abort()` ends every running one; the connections are dropped, not reused. */
export class PreviewJob {
  private readonly running = new Set<PoolClient>();
  private readonly doomed = new Set<PoolClient>();
  private stopped = false;

  constructor(
    private readonly pool: Pool,
    private readonly config: AppConfig,
    /** Statement limit in ms (read per statement; a test lowers it). */
    private readonly timeoutMs: () => number,
  ) {}

  get aborted(): boolean {
    return this.stopped;
  }

  abort(): void {
    this.stopped = true;
    for (const c of this.running) {
      // a connection whose backend may be terminated never goes back to the pool (a late cancel could hit the next
      // statement on a reused connection)
      this.doomed.add(c);
      void this.terminate((c as unknown as { processID: number }).processID);
    }
  }

  /** Ends a backend from a one-off connection: the pool may be fully busy. */
  private async terminate(pid: number): Promise<void> {
    const c = ownClient({
      connectionString: this.config.databaseUrl,
      connectionTimeoutMillis: 3000,
      query_timeout: 3000,
    });
    try {
      await c.connect();
      await c.query('SELECT pg_terminate_backend($1)', [pid]);
    } catch {
      // best effort: the statement limit stops it anyway
    } finally {
      await c.end().catch(() => undefined);
    }
  }

  /** One statement in a read-only transaction with the limit. */
  async run<T extends object>(st: PreviewStatement): Promise<T[]> {
    if (this.stopped) throw new PreviewAborted();
    const { client, release } = await checkOut(this.pool);
    if (this.stopped) {
      // aborted while waiting for a connection: do not start
      release();
      throw new PreviewAborted();
    }
    this.running.add(client);
    let broken = false;
    try {
      await client.query('BEGIN READ ONLY');
      await client.query(
        `SET LOCAL statement_timeout = ${Math.max(1, Math.floor(this.timeoutMs()))}`,
      );
      const res = await client.query<T>(st.sql, st.values);
      await client.query('COMMIT');
      return res.rows;
    } catch (e) {
      try {
        if (isUnanswered(e)) broken = true;
        else await client.query('ROLLBACK');
      } catch {
        broken = true;
      }
      if (this.stopped) throw new PreviewAborted();
      throw e;
    } finally {
      this.running.delete(client);
      release(broken || this.doomed.has(client));
      this.doomed.delete(client);
    }
  }
}

@Injectable()
export class PreviewDb implements OnModuleDestroy {
  private pool: Pool | null = null;
  /** Statement limit; a test lowers it to force a timeout. */
  timeoutMs = 8000;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async onModuleDestroy(): Promise<void> {
    await this.pool?.end();
    this.pool = null;
  }

  private getPool(): Pool {
    if (!this.pool) {
      this.pool = new Pool({
        connectionString: this.config.databaseUrl,
        max: 2,
        connectionTimeoutMillis: 3000,
        idleTimeoutMillis: 30000,
        query_timeout: QUERY_TIMEOUT_MS,
        application_name: 'qtech-ems-preview',
        options: '-c default_transaction_read_only=on',
      });
      this.pool.on('error', () => undefined); // an idle client erroring must not crash the process
    }
    return this.pool;
  }

  async query<T extends object>(text: string, values: unknown[]): Promise<T[]> {
    return this.job().run<T>({ sql: text, values });
  }

  job(): PreviewJob {
    return new PreviewJob(this.getPool(), this.config, () => this.timeoutMs);
  }
}
