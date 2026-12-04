import type { LibrarySource } from './types';
import { staticSource } from './types';

/** Library source of the saved-reports tab. Owner: R1a. Today: the static spec, every row read-only. */
export function buildSavedReportsSource(): LibrarySource | null {
  return staticSource('saved-reports');
}
