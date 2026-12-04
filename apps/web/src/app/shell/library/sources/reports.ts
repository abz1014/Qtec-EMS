import type { LibrarySource } from './types';
import { staticSource } from './types';

/** Library source of the reports tab. Owner: R1a. Today: the static spec, every row read-only. */
export function buildReportsSource(): LibrarySource | null {
  return staticSource('reports');
}
