import { Logger, OnModuleDestroy } from '@nestjs/common';
import sql from 'mssql';
import { QueryCancelled, currentQuerySignal } from '../db/query-cancel';

/** A typed positional parameter. Untyped strings are varchar (BIN2 columns), Dates datetime2(6). */
export interface TypedParam {
  readonly type: () => sql.ISqlType | sql.ISqlTypeFactoryWithNoParams;
  readonly value: unknown;
}

/** nvarchar (unicode) text: display names, names, user agents. */
export const nv = (value: string | null): TypedParam => ({
  type: () => sql.NVarChar(sql.MAX),
  value,
});
/** JSON stored in nvarchar(max). */
export const json = (value: unknown): TypedParam => nv(JSON.stringify(value));
/** bigint carried as a decimal string (JS numbers lose precision above 2^53). */
export const big = (value: string | number | null): TypedParam => ({
  type: () => sql.BigInt(),
  value: value === null ? null : String(value),
});

export type MssqlParam = string | number | boolean | Date | null | TypedParam;

const isTyped = (p: unknown): p is TypedParam =>
  typeof p === 'object' && p !== null && !(p instanceof Date) && 'type' in p && 'value' in p;

/** Statement executor bound to one transaction (same shape as the PG AppTx). */
export interface MssqlTx {
  query<T>(text: string, params?: MssqlParam[]): Promise<T[]>;
  execute(text: string, params?: MssqlParam[]): Promise<number>;
}

/** Parses sqlserver://user:password@host[:port][/instance]?database=NAME&encrypt=disable&TrustServerCertificate=true */
export function parseSqlServerUrl(dsn: string): sql.config {
  const u = new URL(dsn);
  if (u.protocol !== 'sqlserver:')
    throw new Error('MSSQL connection URL must start with sqlserver://');
  const database = u.searchParams.get('database');
  if (!database) throw new Error('MSSQL connection URL needs ?database=NAME');
  if (!u.username) throw new Error('MSSQL connection URL needs a SQL login (user:password@)');
  const q = (k: string) =>
    [...u.searchParams.entries()].find(([n]) => n.toLowerCase() === k)?.[1]?.toLowerCase();
  const instance = u.pathname.replace(/^\/+/, '');
  return {
    server: decodeURIComponent(u.hostname),
    port: u.port ? Number(u.port) : instance ? undefined : 1433,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database,
    pool: { max: 3, min: 0, idleTimeoutMillis: 30000 },
    connectionTimeout: 3000,
    requestTimeout: 10000,
    options: {
      instanceName: instance || undefined,
      encrypt: q('encrypt') ? !['disable', 'false', 'no'].includes(q('encrypt') as string) : true,
      trustServerCertificate: q('trustservercertificate') === 'true',
      appName: 'qtech-ems-api-app',
      useUTC: true,
    },
  };
}

function bind(req: sql.Request, params: MssqlParam[]): void {
  params.forEach((p, i) => {
    const name = `p${i + 1}`;
    if (isTyped(p)) req.input(name, p.type(), p.value);
    else if (p instanceof Date) req.input(name, sql.DateTime2(6), p);
    else if (typeof p === 'boolean') req.input(name, sql.Bit(), p);
    else if (typeof p === 'number')
      req.input(name, Number.isInteger(p) ? sql.Int() : sql.Float(), p);
    else req.input(name, sql.VarChar(sql.MAX), p);
  });
}

/**
 * Small write pool (max 3) for the API-owned `app` schema on SQL Server; counterpart of
 * AppDbService. Parameters are @p1, @p2, ... Every table name in the repositories is
 * schema-qualified (app.* / dbo.*) because the login's default schema is not relied upon.
 */
export class MssqlAppDb implements OnModuleDestroy {
  private readonly logger = new Logger(MssqlAppDb.name);
  private readonly pool: sql.ConnectionPool;
  private ready?: Promise<unknown>;

  constructor(dsn: string) {
    this.pool = new sql.ConnectionPool(parseSqlServerUrl(dsn));
    this.pool.on('error', (err) => this.logger.warn(`mssql pool error: ${err.message}`));
  }

  private connected(): Promise<unknown> {
    this.ready ??= this.pool.connect().catch((err) => {
      this.ready = undefined;
      throw err;
    });
    return this.ready;
  }

  async query<T>(text: string, params: MssqlParam[] = []): Promise<T[]> {
    await this.connected();
    const req = this.pool.request();
    bind(req, params);
    const signal = currentQuerySignal();
    if (!signal) return (await req.query(text)).recordset as unknown as T[];
    // A job that was aborted (B5.4e preview/run timeout) cancels the running request at the server.
    if (signal.aborted) throw new QueryCancelled();
    const onAbort = (): void => req.cancel();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      return (await req.query(text)).recordset as unknown as T[];
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  async execute(text: string, params: MssqlParam[] = []): Promise<number> {
    await this.connected();
    const req = this.pool.request();
    bind(req, params);
    const res = await req.query(text);
    return res.rowsAffected.reduce((a, b) => a + b, 0);
  }

  /** One transaction on a dedicated connection; COMMIT on success, ROLLBACK when `fn` throws. */
  async transaction<R>(fn: (tx: MssqlTx) => Promise<R>): Promise<R> {
    await this.connected();
    const t = new sql.Transaction(this.pool);
    await t.begin();
    const tx: MssqlTx = {
      query: async <T>(text: string, params: MssqlParam[] = []) => {
        const req = new sql.Request(t);
        bind(req, params);
        return (await req.query(text)).recordset as unknown as T[];
      },
      execute: async (text, params = []) => {
        const req = new sql.Request(t);
        bind(req, params);
        return (await req.query(text)).rowsAffected.reduce((a, b) => a + b, 0);
      },
    };
    try {
      const result = await fn(tx);
      await t.commit();
      return result;
    } catch (err) {
      await t.rollback().catch(() => undefined);
      throw err;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.close();
  }
}
