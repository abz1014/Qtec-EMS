import { useCallback } from 'react';
import { conflictOf } from '@/shared/library/useLibrary';
import {
  useCreateLibraryItem,
  useDeleteLibraryItem,
  useRenameLibraryItem,
} from '@/shared/library/useLibrary';
import { api } from '@/shared/api/client';
import { lostAnswerText } from '@/shared/api/lostAnswer';
import type { LibItem } from '../librarySpec';

/** Callbacks the host can override; every one is optional (a missing one disables its menu entry). */
export interface LibraryCallbacks {
  /** "Copy to My Dashboards" on a system item. Default copies items that have an API id. */
  onCopyToMy?: (item: LibItem) => Promise<void> | void;
  /** Home button. Default navigates to the default dashboard. */
  onHome?: () => void;
}

export const SYSTEM_REASON = 'System items are read-only. Use Copy to My Dashboards.';
export const SHARED_REASON = 'Only engineers and admins can save shared dashboards.';
/** Rename and Delete (and Edit) on a shared item need `library.write.shared` (DEV-044). */
export const SHARED_CHANGE_REASON = 'Only engineers and admins can change shared dashboards.';
/** Rename and Delete on a built-in row; the Dashboards text also says how to get an editable copy. */
export const systemReason = (tab: string): string =>
  tab === 'dashboards' ? SYSTEM_REASON : 'Built-in items are read-only.';
const SHARED_NOUNS: Partial<Record<string, string>> = {
  trends: 'trends',
  alarms: 'views',
  'saved-reports': 'reports',
};
/** `SHARED_CHANGE_REASON`, naming what the tab's shared items are. */
export const sharedChangeReason = (tab: string): string =>
  SHARED_CHANGE_REASON.replace('dashboards', SHARED_NOUNS[tab] ?? 'dashboards');
export const NO_ID_REASON = 'This item has no stored copy to change.';
export const NO_WRITE_REASON = 'Your role cannot change library items.';
export const NO_VIEW_REASON = 'Your role cannot save views';
/** Navigation state of the library's "New view": the alarm page opens its Save view window once. */
export const OPEN_SAVE_VIEW = 'openSaveView';

/** A copy that failed while its source was read: nothing was sent to be stored. */
class NothingSent extends Error {}

/** Human message for a failed write; a 409 means someone else changed or deleted the item. */
export function writeError(err: unknown, verb: string): string {
  const c = conflictOf(err);
  if (c) {
    return c.currentRevision === null
      ? 'This item was deleted elsewhere. Refresh the list.'
      : `This item was changed elsewhere. Refresh the list, then ${verb} again.`;
  }
  const refused = `Could not ${verb} this item.`;
  if (err instanceof NothingSent) return refused;
  return lostAnswerText(err) ?? refused;
}

/** Writes on stored items (rename and move with If-Match, duplicate, delete, copy). */
export function useLibraryWrites() {
  const create = useCreateLibraryItem();
  const rename = useRenameLibraryItem();
  const del = useDeleteLibraryItem();
  const renameItem = useCallback(
    (item: LibItem, name: string) =>
      rename.mutateAsync({ id: item.apiId!, change: { name }, revision: item.revision ?? 0 }),
    [rename],
  );
  const moveItem = useCallback(
    (item: LibItem, folder: string) =>
      rename.mutateAsync({ id: item.apiId!, change: { folder }, revision: item.revision ?? 0 }),
    [rename],
  );
  const copyItem = useCallback(
    async (item: LibItem, name: string, scope: 'private' | 'shared' = 'private', folder = '') => {
      const full = await api.libraryItem(item.apiId!).catch(() => {
        throw new NothingSent();
      });
      return create.mutateAsync({
        kind:
          full.kind === 'report' || full.kind === 'trend' || full.kind === 'alarm_view'
            ? full.kind
            : 'dashboard',
        scope,
        name,
        folder,
        doc: full.doc,
      });
    },
    [create],
  );
  const deleteItem = useCallback(
    (item: LibItem) => del.mutateAsync({ id: item.apiId!, revision: item.revision }),
    [del],
  );
  return { renameItem, moveItem, copyItem, deleteItem };
}
