import { existsSync } from 'node:fs';
import { isIP } from 'node:net';
import { join, resolve } from 'node:path';

export type DbEngine = 'postgres' | 'mssql';

export interface AppConfig {
  /** Defaults to postgres when omitted. */
  dbEngine?: DbEngine;
  databaseUrl: string;
  host: string;
  port: number;
  allowRemote: boolean;
  /** Collector SSE stream the /live relay connects to; undefined disables the relay. */
  liveUrl?: string;
  /** A device is online when its latest good sample is at most this many seconds old. */
  onlineThresholdS?: number;
  /** Directory with the built web app (index.html); undefined disables static serving. */
  webDist?: string;
  /** Authentication mode. Defaults to 'on'; 'off' is accepted only on a loopback host (dev/demo). */
  auth?: 'on' | 'off';
  /** PEM files for serving HTTPS directly. Both or neither. */
  tlsCertFile?: string;
  tlsKeyFile?: string;
  /** A reverse proxy terminates TLS in front of the API. */
  tlsOffload?: boolean;
}

export const DEFAULT_LIVE_URL = 'http://127.0.0.1:9108/live/stream';
export const DEFAULT_ONLINE_THRESHOLD_S = 15;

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
  // mssql stays rejected until F6 delivers MssqlHistoryRepository; the app repositories (A15) are ready.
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
      `API_HOST "${host}" is not a loopback address. ` +
        'Set API_ALLOW_REMOTE=1 to bind it anyway (requires AUTH=on and TLS).',
    );
  }

  const authRaw = env.AUTH?.trim().toLowerCase() || 'on';
  if (authRaw !== 'on' && authRaw !== 'off') {
    throw new Error(`AUTH must be "on" or "off", got "${authRaw}"`);
  }
  const auth: 'on' | 'off' = authRaw;
  if (auth === 'off' && !isLoopbackHost(host)) {
    throw new Error(`AUTH=off is only allowed on a loopback API_HOST, got "${host}"`);
  }

  const tlsCertFile = env.TLS_CERT_FILE?.trim() || undefined;
  const tlsKeyFile = env.TLS_KEY_FILE?.trim() || undefined;
  if ((tlsCertFile === undefined) !== (tlsKeyFile === undefined)) {
    throw new Error('TLS_CERT_FILE and TLS_KEY_FILE must be set together');
  }
  const tlsOffload = env.TLS_OFFLOAD === '1';
  if (tlsOffload && tlsCertFile !== undefined) {
    throw new Error('TLS_OFFLOAD=1 cannot be combined with TLS_CERT_FILE/TLS_KEY_FILE');
  }
  if (allowRemote && tlsCertFile === undefined && !tlsOffload) {
    throw new Error(
      'API_ALLOW_REMOTE=1 requires TLS_CERT_FILE and TLS_KEY_FILE, or TLS_OFFLOAD=1 behind a TLS proxy',
    );
  }

  const rawLive = env.LIVE_URL?.trim();
  let liveUrl: string | undefined =
    rawLive === undefined || rawLive === '' ? DEFAULT_LIVE_URL : rawLive;
  if (/^(off|none|disabled)$/i.test(liveUrl)) liveUrl = undefined;
  if (liveUrl !== undefined && !/^https?:\/\//i.test(liveUrl)) {
    throw new Error(`LIVE_URL must be an http(s) URL (or "off"), got "${liveUrl}"`);
  }

  const rawThreshold = env.ONLINE_THRESHOLD_S?.trim();
  const onlineThresholdS =
    rawThreshold === undefined || rawThreshold === ''
      ? DEFAULT_ONLINE_THRESHOLD_S
      : Number(rawThreshold);
  if (!Number.isFinite(onlineThresholdS) || onlineThresholdS <= 0 || onlineThresholdS > 86400) {
    throw new Error(`ONLINE_THRESHOLD_S must be a number in (0, 86400], got "${rawThreshold}"`);
  }

  // Default: apps/web/dist next to this package (works from src/ and dist/).
  const webDistRaw = env.WEB_DIST?.trim();
  const webDistDir = webDistRaw
    ? resolve(webDistRaw)
    : resolve(__dirname, '..', '..', 'web', 'dist');
  const webDist = existsSync(join(webDistDir, 'index.html')) ? webDistDir : undefined;

  return {
    dbEngine: engine,
    databaseUrl,
    host,
    port,
    allowRemote,
    liveUrl,
    onlineThresholdS,
    webDist,
    auth,
    tlsCertFile,
    tlsKeyFile,
    tlsOffload,
  };
}
