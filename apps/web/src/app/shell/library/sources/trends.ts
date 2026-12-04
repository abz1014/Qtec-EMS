import type { LibrarySource } from './types';
import { staticSource } from './types';

/** Library source of the trends tab. Owner: T1. Today: the static spec, every row read-only. */
export function buildTrendsSource(): LibrarySource | null {
  return staticSource('trends');
}
