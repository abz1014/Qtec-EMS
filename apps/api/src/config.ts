import { isIP } from 'node:net';

export type DbEngine = 'postgres';

export interface AppConfig {
  /** Defaults to postgres when omitted. */
  dbEngine?: DbEngine;
  databaseUrl: string;
  host: string;
  port: number;
  allowRemote: boolean;
}

/** Replace the password in a connection string so it can be logged. */
export function redactDsn(dsn: string): string {
  return dsn.replace(/(:\/\/[^:/@\s]*):[^@\s]*@/, '$1:****@');
}

export function isLoopbackHost(host: string): boolean {
  const h = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1') return true;
  if (isIP(h) === 4) return h.startsWith('127.');
  return false;
}

/**
 * Read and validate configuration from the environment.
 * Throws on invalid input; the message never contains the DATABASE_URL password.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error('DATABASE_URL is required');

  const engine = env.DB_ENGINE?.trim().toLowerCase() || 'postgres';
  if (engine !== 'postgres') {
    throw new Error(`DB_ENGINE "${engine}" is not supported yet; only "postgres" is available`);
  }

  const host = (env.API_HOST?.trim() || '127.0.0.1').toLowerCase();
  const rawPort = env.API_PORT?.trim() || '3000';
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port > 65535) {
    throw new Error(`API_PORT must be an integer 0-65535, got "${rawPort}"`);
  }

  const allowRemote = env.API_ALLOW_REMOTE === '1';
  if (!isLoopbackHost(host) && !allowRemote) {
    throw new Error(
      `API_HOST "${host}" is not a loopback address. Authentication is not implemented yet; ` +
        'set API_ALLOW_REMOTE=1 to bind it anyway.',
    );
  }
  return { dbEngine: engine, databaseUrl, host, port, allowRemote };
}
