import type { LibraryItemSummary } from '@qtech-ems/contracts';
import { LIBRARY_SPECS, type LibFolder, type LibrarySpec } from '../../librarySpec';
import type { UiTab } from '../../../uiFlags';

/**
 * Where a tab's rows come from. System items are the static spec (later SD1's API list); user items
 * are stored library items. `folders()` returns the merged, ready-to-render folders.
 */
export interface LibrarySource {
  spec: LibrarySpec;
  folders: () => LibFolder[];
}

/** Stored dashboards as listed by `GET /library` (null while not loaded). */
export type StoredLibrary = {
  mine: LibraryItemSummary[];
  shared: LibraryItemSummary[];
  system?: LibraryItemSummary[];
} | null;

/** A tab whose rows are the static spec, every row read-only (today's behaviour of every tab but dashboards). */
export function staticSource(tab: UiTab): LibrarySource | null {
  const base = LIBRARY_SPECS[tab];
  if (!base) return null;
  return {
    spec: base,
    folders: () =>
      base.folders.map((f) => ({ ...f, items: f.items.map((i) => ({ ...i, system: true })) })),
  };
}
