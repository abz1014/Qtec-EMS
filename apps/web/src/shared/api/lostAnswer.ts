import { ApiError } from './client';

/** What the write would have done. */
export type Write = 'saved' | 'deleted' | 'changed';

/**
 * The words for a save, delete or rename that failed without a clear refusal: no answer, 502, 503, 504, or a 500 that
 * does not say what happened. The change may be stored, so nothing here says it is not, and nothing is sent again.
 * Null for a refusal (400, 403, 404, 409, 422 and the like): the caller keeps its own words.
 */
export function lostAnswerText(e: unknown, did: Write = 'saved'): string | null {
  const api = e instanceof ApiError ? e : null;
  if (api && ![500, 502, 503, 504].includes(api.status)) return null;
  // the server's own words for a change that is stored but could not be shown
  if (api?.status === 500 && /was saved/i.test(api.message)) return null;
  const who = api && /database unavailable/i.test(api.message) ? 'database' : 'server';
  return `The ${who} did not answer. Your change may or may not have been ${did}. Reload the page and check before you try again.`;
}
