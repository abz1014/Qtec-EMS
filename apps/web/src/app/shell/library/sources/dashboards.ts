import type { LibraryItemSummary } from '@qtech-ems/contracts';
import { MY_FOLDER, LIBRARY_SPECS, type LibFolder, type LibItem } from '../../librarySpec';
import type { LibrarySource, StoredLibrary } from './types';

const toItem = (i: LibraryItemSummary, badge?: string) => ({
  id: i.id,
  name: i.name,
  apiId: i.id,
  revision: i.revision,
  scope: badge ? ('shared' as const) : ('private' as const),
  ...(badge ? { badge } : {}),
});

/**
 * Library source of the dashboards tab. Owner: D5. Merges stored dashboards into the "My Dashboards" folder.
 * `stored` null means not loaded: the folder is then empty (the mockup's sample "Copy of ..." row is routing
 * sample data, never shown as a real item).
 */
export function buildDashboardsSource(stored: StoredLibrary): LibrarySource | null {
  const base = LIBRARY_SPECS.dashboards;
  if (!base) return null;
  // System dashboards served by the API have stable ids `sys-<folder>-<item>` (SD1). A spec row gets the id
  // only when the API lists it, which enables "Copy to My Dashboards" (it reads the document by that id).
  const systemIds = new Set((stored?.system ?? []).map((i) => i.id));
  const withApiId = (folderId: string, i: LibItem): LibItem => {
    const id = `sys-${folderId}-${i.id}`;
    return { ...i, system: true, ...(systemIds.has(id) ? { apiId: id, revision: 0 } : {}) };
  };
  const folders = (): LibFolder[] =>
    base.folders.map((f) =>
      f.id === MY_FOLDER
        ? {
            ...f,
            items: [
              ...(stored?.mine ?? []).map((i) => toItem(i)),
              ...(stored?.shared ?? []).map((i) => toItem(i, 'Shared')),
            ],
          }
        : { ...f, items: f.items.map((i) => withApiId(f.id, i)) },
    );
  return { spec: base, folders };
}
