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
