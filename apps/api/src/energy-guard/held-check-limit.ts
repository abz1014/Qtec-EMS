import { withQuerySignal } from '../db/query-cancel';

/**
 * How long the check for held readings may take before it is stopped and said as "Could not check" (C-1). It is
 * shorter than the statement and the preview limit (both 10 s). It must also stay below `APP_POOL_WAIT_MS`: a
 * hanging check holds one of the few app database connections, and other requests give up waiting for one after
 * that time.
 */
export const HELD_CHECK_LIMIT_MS = 2000;

/**
 * Runs the check under its limit: at the limit, or when `signal` (the caller) aborts, its database query is
 * cancelled and this rejects at once, also when the check itself never answers.
 */
export function withHeldCheckLimit<T>(
  signal: AbortSignal | undefined,
  run: (limit: AbortSignal) => Promise<T>,
): Promise<T> {
  const timeout = AbortSignal.timeout(HELD_CHECK_LIMIT_MS);
  const limit = signal ? AbortSignal.any([signal, timeout]) : timeout;
  if (limit.aborted) return Promise.reject(limit.reason as Error);
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => reject(limit.reason as Error);
    limit.addEventListener('abort', stop, { once: true });
    void withQuerySignal(limit, () => run(limit))
      .then(resolve, reject)
      .finally(() => limit.removeEventListener('abort', stop));
  });
}
