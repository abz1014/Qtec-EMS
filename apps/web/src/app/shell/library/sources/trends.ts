import type { LibraryItemSummary } from '@qtech-ems/contracts';
import { MY_FOLDER, type LibItem } from '../../librarySpec';
import type { LibrarySource, StoredLibrary } from './types';
import { staticSource } from './types';

const toItem = (i: LibraryItemSummary, badge?: string): LibItem => ({
  id: i.id,
  name: i.name,
  apiId: i.id,
  revision: i.revision,
  scope: badge ? ('shared' as const) : ('private' as const),
  ...(badge ? { badge } : {}),
});

/**
 * Library source of the trends tab. Owner: T1, B3.4. The six system trends are the static spec, every row
 * read-only (they stay defined in the web app, DEV-034). Stored trends (kind `trend`, own and shared) show in a
 * "My trends" folder that exists only while there is at least one (DEV-033), so an empty library is the mockup's.
 */
export function buildTrendsSource(stored: StoredLibrary = null): LibrarySource | null {
  const base = staticSource('trends');
  if (!base) return null;
  const mine: LibItem[] = [
    ...(stored?.mine ?? []).map((i) => toItem(i)),
    ...(stored?.shared ?? []).map((i) => toItem(i, 'Shared')),
  ];
  if (mine.length === 0) return base;
  return {
    spec: base.spec,
    folders: () => [...base.folders(), { id: MY_FOLDER, name: 'My trends', items: mine }],
  };
}
