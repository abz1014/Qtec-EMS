import type { LibraryItemSummary } from '@qtech-ems/contracts';
import type { LibItem } from '../../librarySpec';
import type { LibrarySource, StoredLibrary } from './types';
import { staticSource } from './types';

/** Folder id of the saved views; it is also the path segment (`/alarms/views/:id`). */
export const VIEWS_FOLDER = 'views';

const toItem = (i: LibraryItemSummary, badge?: string): LibItem => ({
  id: i.id,
  name: i.name,
  apiId: i.id,
  revision: i.revision,
  scope: badge ? ('shared' as const) : ('private' as const),
  ...(badge ? { badge } : {}),
});

/**
 * Library source of the alarms tab. Owner: L1, B2.5b. The built-in pages are the static spec, every row read-only
 * (System items). Stored views (kind `alarm_view`, own and shared) show in a "My views" folder that exists only
 * while there is at least one, so an empty library is the mockup's.
 */
export function buildAlarmsSource(stored: StoredLibrary = null): LibrarySource | null {
  const base = staticSource('alarms');
  if (!base) return null;
  const mine: LibItem[] = [
    ...(stored?.mine ?? []).map((i) => toItem(i)),
    ...(stored?.shared ?? []).map((i) => toItem(i, 'Shared')),
  ];
  if (mine.length === 0) return base;
  return {
    spec: base.spec,
    folders: () => [...base.folders(), { id: VIEWS_FOLDER, name: 'My views', items: mine }],
  };
}
