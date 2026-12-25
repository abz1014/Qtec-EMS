import { isDbUnavailable } from '../common/all-exceptions.filter';

/**
 * Database errors that retrying cannot fix: bad data or a violated constraint. Connection loss, timeouts,
 * deadlocks and serialization failures are not in this set, they are worth retrying.
 */

/** SQL Server: conversion and truncation (241, 242, 245, 220, 8114, 8115, 8152), null/FK/unique (515, 547, 2601, 2627). */
const MSSQL_PERMANENT = new Set([220, 241, 242, 245, 515, 547, 2601, 2627, 8114, 8115, 8152]);

export function isPermanentDbError(err: unknown): boolean {
  const e = err as {
    code?: unknown;
    number?: unknown;
    originalError?: { number?: unknown };
  } | null;
  if (!e || typeof e !== 'object') return false;
  // Postgres SQLSTATE class 22 (data exception, 22P02 invalid input) and 23 (integrity constraint violation)
  if (typeof e.code === 'string' && /^(22|23)[0-9A-Z]{3}$/.test(e.code)) return true;
  const n = typeof e.number === 'number' ? e.number : e.originalError?.number;
  return typeof n === 'number' && MSSQL_PERMANENT.has(n);
}

/** SQL Server and its driver: connection gone, not open or timed out; 1205 is a deadlock. */
const MSSQL_AWAY = new Set(['ESOCKET', 'ETIMEOUT', 'ECONNCLOSED', 'ENOTOPEN']);

/**
 * The database could not take the write now and will later: gone, refused, reset, timing out, shutting down, out of
 * connections, or a deadlock or serialisation failure. Such a try is never counted against a write (F-9).
 */
export function isTransientDbError(err: unknown): boolean {
  if (isDbUnavailable(err)) return true;
  const e = err as {
    code?: unknown;
    number?: unknown;
    originalError?: { number?: unknown };
  } | null;
  // 57014: the statement ran out of time
  if (e?.code === '40001' || e?.code === '40P01' || e?.code === '57014') return true;
  if (typeof e?.code === 'string' && MSSQL_AWAY.has(e.code)) return true;
  return (e?.number ?? e?.originalError?.number) === 1205;
}

/** `code` (Postgres) or `number` (SQL Server) of an error, for a log line. */
export function dbErrorCode(err: unknown): string {
  const e = err as {
    code?: unknown;
    number?: unknown;
    originalError?: { number?: unknown };
  } | null;
  const n = e?.number ?? e?.originalError?.number;
  return String(typeof e?.code === 'string' ? e.code : (n ?? 'unknown'));
}
