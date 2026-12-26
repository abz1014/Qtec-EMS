import { ApiError } from '@/shared/api/client';
import { lostAnswerText } from '@/shared/api/lostAnswer';

/** Plain message for a failed write; the API's own text is already user-facing. */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.body?.message ?? e.message;
  return 'Could not reach the server.';
}

/** As `errorText`, and where the answer does not say whether an account was saved, says so. */
export function writeErrorText(e: unknown): string {
  const text = errorText(e);
  if (lostAnswerText(e) === null) return text;
  return `${text.replace(/\.$/, '')}. It may have been saved. Check before you try again; if you changed your password, try the new one.`;
}
