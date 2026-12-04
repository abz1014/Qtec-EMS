import { useQuery } from '@tanstack/react-query';
import type { LibraryItemSummary } from '@qtech-ems/contracts';
import { api } from '@/shared/api/client';
import { libraryKey } from '@/shared/library/useLibrary';
import {
  LIBRARY_SPECS,
  MY_FOLDER,
  type LibFolder,
  type LibItem,
  type LibrarySpec,
} from '../librarySpec';
import type { UiTab } from '../../uiFlags';

/**
 * Where a tab's rows come from. System items are the static spec (later SD1's API list); user items
 * are stored library items. `folders()` returns the merged, ready-to-render folders.
 */
export interface LibrarySource {
  spec: LibrarySpec;
  folders: () => LibFolder[];
}

const toItem = (i: LibraryItemSummary, badge?: string) => ({
  id: i.id,
  name: i.name,
  apiId: i.id,
  revision: i.revision,
  ...(badge ? { badge } : {}),
});

/**
 * Merges stored dashboards into the "My Dashboards" folder. `stored` null means not loaded: the folder is
 * then empty (the mockup's sample "Copy of ..." row is routing sample data, never shown as a real item).
 */
export function buildSource(
  tab: UiTab,
  stored: {
    mine: LibraryItemSummary[];
    shared: LibraryItemSummary[];
    system?: LibraryItemSummary[];
  } | null,
): LibrarySource | null {
  const base = LIBRARY_SPECS[tab];
  if (!base) return null;
  // System dashboards served by the API have stable ids `sys-<folder>-<item>` (SD1). A spec row gets the id
  // only when the API lists it, which enables "Copy to My Dashboards" (it reads the document by that id).
  const systemIds = new Set((stored?.system ?? []).map((i) => i.id));
  const withApiId = (folderId: string, i: LibItem): LibItem => {
    const id = `sys-${folderId}-${i.id}`;
    return { ...i, system: true, ...(systemIds.has(id) ? { apiId: id, revision: 0 } : {}) };
  };
  const folders = (): LibFolder[] =>
    tab !== 'dashboards'
      ? base.folders.map((f) => ({ ...f, items: f.items.map((i) => ({ ...i, system: true })) }))
      : base.folders.map((f) =>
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

/** Library source for a tab. Only the dashboards tab reads stored items today. */
export function useLibrarySource(tab: UiTab): LibrarySource | null {
  const q = useQuery({
    queryKey: libraryKey('dashboard'),
    queryFn: ({ signal }) => api.library({ kind: 'dashboard' }, signal),
    staleTime: 10_000,
    enabled: tab === 'dashboards',
  });
  return buildSource(
    tab,
    q.data ? { mine: q.data.mine, shared: q.data.shared, system: q.data.system } : null,
  );
}
