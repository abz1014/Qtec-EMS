import type { LibrarySource } from './types';
import { staticSource } from './types';

/** Library source of the alarms tab. Owner: L1. Today: the static spec, every row read-only. */
export function buildAlarmsSource(): LibrarySource | null {
  return staticSource('alarms');
}
