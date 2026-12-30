import type { LibraryItemSummary } from '@qtech-ems/contracts';
import { MY_FOLDER, LIBRARY_SPECS, type LibFolder, type LibItem } from '../../librarySpec';
import { folderKey, isReservedFolder } from '../folders';
import type { LibrarySource, StoredLibrary } from './types';

const toItem = (i: LibraryItemSummary, folder: string, badge?: string): LibItem => ({
  id: i.id,
  name: i.name,
  apiId: i.id,
  revision: i.revision,
  scope: badge ? ('shared' as const) : ('private' as const),
  ownerId: i.ownerId,
  folder,
  ...(badge ? { badge } : {}),
});

/** Folder key of a stored item; '' is "My Dashboards" (no folder, a blank one, or a built-in folder's name). */
const keyOf = (i: LibraryItemSummary) => (isReservedFolder(i.folder) ? '' : folderKey(i.folder));

/** Each folder's shown spelling is the one of its oldest dashboard (createdAt, then id). */
function folderNames(items: readonly LibraryItemSummary[]): Map<string, string> {
  const age = (i: LibraryItemSummary) => `${i.createdAt ?? ''} ${i.id}`;
  const names = new Map<string, string>();
  for (const i of [...items].sort((a, b) => (age(a) < age(b) ? -1 : 1))) {
    const key = keyOf(i);
    if (key && !names.has(key)) names.set(key, i.folder.trim());
  }
  return names;
}

/**
 * Library source of the dashboards tab. Owner: D5. Stored dashboards without a folder are in "My Dashboards";
 * each folder of the others follows it, by name, and exists only while a listed dashboard is in it. Their URLs
 * stay `/dashboards/my/<id>`. `stored` null means not loaded: "My Dashboards" is then empty (the mockup's
 * sample "Copy of ..." row is routing sample data, never shown as a real item).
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
  const folders = (): LibFolder[] => {
    const mine = stored?.mine ?? [];
    const shared = stored?.shared ?? [];
    const names = folderNames([...mine, ...shared]);
    const itemsOf = (key: string): LibItem[] => {
      const name = names.get(key) ?? '';
      return [
        ...mine.filter((i) => keyOf(i) === key).map((i) => toItem(i, name)),
        ...shared.filter((i) => keyOf(i) === key).map((i) => toItem(i, name, 'Shared')),
      ];
    };
    const own: LibFolder[] = [...names]
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([key, name]) => ({
        id: `folder:${key}`,
        path: MY_FOLDER,
        name,
        items: itemsOf(key),
      }));
    return base.folders.flatMap((f) =>
      f.id === MY_FOLDER
        ? [{ ...f, items: itemsOf('') }, ...own]
        : [{ ...f, items: f.items.map((i) => withApiId(f.id, i)) }],
    );
  };
  return { spec: base, folders };
}
