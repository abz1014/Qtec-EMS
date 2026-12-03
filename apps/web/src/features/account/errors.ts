import { ApiError } from '@/shared/api/client';

/** Plain message for a failed write; the API's own text is already user-facing. */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.body?.message ?? e.message;
  return 'Could not reach the server.';
}
