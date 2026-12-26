import { ApiError, NoNetworkError, isFailedWrite } from '@/shared/api/client';
import { lostAnswerText } from '@/shared/api/lostAnswer';

export const SAVED_UNDER_YOUR_NAME =
  'A newer version was saved under your name. Your change may already be stored. Review the differences.';

/** A 409 whose newer version the caller saved (`savedByYou`), as when the browser sends a save twice. */
export const savedByYou = (e: unknown): boolean =>
  e instanceof ApiError &&
  e.status === 409 &&
  (e.body?.details as { savedByYou?: unknown } | undefined)?.savedByYou === true;

/** Plain message for a failed write; the API's own text is already user-facing. */
export function errorText(e: unknown): string {
  if (savedByYou(e)) return SAVED_UNDER_YOUR_NAME;
  // a write without a clear answer must not read as "not saved"
  const lost = e instanceof NoNetworkError || isFailedWrite(e) ? lostAnswerText(e) : null;
  if (lost) return lost;
  if (e instanceof ApiError) return e.body?.message ?? e.message;
  return 'Could not reach the server.';
}

/** As `errorText`, for the change of your own password: a lost answer also says which password to try. */
export function writeErrorText(e: unknown): string {
  const lost = lostAnswerText(e);
  // with no network the words already say it was probably not sent: nothing is added that says otherwise
  if (lost === null || e instanceof NoNetworkError) return errorText(e);
  return `${lost} If you changed your password, try the new one.`;
}
