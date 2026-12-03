import type { LibraryItem } from '@qtech-ems/contracts';

/**
 * System library items ship with the app (AD-A2): versioned with the code, read-only by construction and
 * never stored in `app.library_item`. The web app renders the Plant Summary dashboard from code (A16), so
 * the API list is empty until a system document needs to be shared with other clients.
 */
export const SYSTEM_ITEMS: readonly LibraryItem[] = [];

export function findSystemItem(id: string): LibraryItem | undefined {
  return SYSTEM_ITEMS.find((i) => i.id === id);
}
