import type { LibrarySource } from './types';
import { staticSource } from './types';

/** Library source of the whats-new tab. Owner: R1a. Today: the static spec, every row read-only. */
export function buildWhatsNewSource(): LibrarySource | null {
  return staticSource('whats-new');
}
