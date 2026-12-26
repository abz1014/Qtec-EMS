import { ApiError, NoNetworkError } from './client';

/**
 * The words for a write that failed without a clear answer: no answer at all, or a status from 500 on. The change may
 * be stored, so nothing here says it is not, and nothing is sent again.
 * Null where the answer is clear, and the caller keeps its own words: a refusal (below 500), 501, a 503 the API
 * explains itself (the alarm queue is busy, a change stored late, ...), or a 500 that says the change was saved.
 */
export function lostAnswerText(e: unknown): string | null {
  if (e instanceof NoNetworkError) return e.message;
  const api = e instanceof ApiError ? e : null;
  const database = !!api && /database unavailable/i.test(api.message);
  if (api) {
    if (api.status < 500 || api.status === 501) return null;
    // the API's own JSON answer (a proxy's error page has no body here)
    if (api.status === 503 && api.body?.message && !database) return null;
    // the server's own words for a change that is stored but could not be shown
    if (api.status === 500 && /was saved/i.test(api.message)) return null;
  }
  const who = database ? 'database' : 'server';
  return `The ${who} did not answer, so we do not know if this was done. Reload the page and check before you try again.`;
}
