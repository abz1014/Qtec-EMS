import type { LibrarySource } from './types';
import { staticSource } from './types';

/** Library source of the diagrams tab. Owner: X2.0 (G3 may extend it in wave 3). Today: the static spec, every row read-only. */
export function buildDiagramsSource(): LibrarySource | null {
  return staticSource('diagrams');
}
