import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateLibraryItemRequest,
  LibraryItem,
  LibraryItemSummary,
  LibraryKind,
  RenameLibraryItemRequest,
} from '@qtech-ems/contracts';
import { ApiError, api } from '@/shared/api/client';
import type { LibraryEntry } from './LibraryPanel';

export const libraryKey = (kind: LibraryKind = 'dashboard', siteId?: string) =>
  ['library', kind, siteId ?? 'default'] as const;
export const libraryItemKey = (id: string) => ['library', 'item', id] as const;

export const toEntry = (i: LibraryItemSummary): LibraryEntry => ({
  id: i.id,
  name: i.name,
  kind: i.kind,
  folder: i.folder || undefined,
});

/** GET /library grouped System / Shared / My, plus the same groups as LibraryPanel entries. */
export function useLibrary(kind: LibraryKind = 'dashboard', siteId?: string) {
  const q = useQuery({
    queryKey: libraryKey(kind, siteId),
    queryFn: ({ signal }) => api.library({ kind, siteId }, signal),
    staleTime: 10_000,
  });
  const entries = useMemo(
    () => ({
      system: (q.data?.system ?? []).map(toEntry),
      shared: (q.data?.shared ?? []).map(toEntry),
      mine: (q.data?.mine ?? []).map(toEntry),
    }),
    [q.data],
  );
  return { ...q, entries };
}

/** One stored item with its document. Pass null for system or unsaved items. */
export function useLibraryItem(id: string | null, opts: { retryErrorMs?: number } = {}) {
  const { retryErrorMs } = opts;
  return useQuery({
    queryKey: libraryItemKey(id ?? ''),
    queryFn: ({ signal }) => api.libraryItem(id as string, signal),
    enabled: id !== null,
    staleTime: 0,
    // A wall screen cannot be reloaded by hand: while the load is failing, try again on its own.
    refetchInterval: retryErrorMs
      ? (q) => (q.state.status === 'error' ? retryErrorMs : false)
      : false,
  });
}

/** 409 details: the item's current revision, or null when it was deleted meanwhile. */
export function conflictOf(err: unknown): { currentRevision: number | null } | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const d = (err.body as { details?: { currentRevision?: number | null } } | null)?.details;
  return { currentRevision: d?.currentRevision ?? null };
}

function useAfterWrite() {
  const qc = useQueryClient();
  return (item: LibraryItem | null, id?: string) => {
    if (item) qc.setQueryData(libraryItemKey(item.id), item);
    else if (id) qc.removeQueries({ queryKey: libraryItemKey(id) });
    return qc.invalidateQueries({
      queryKey: ['library'],
      predicate: (q) => q.queryKey[1] !== 'item',
    });
  };
}

export function useCreateLibraryItem() {
  const after = useAfterWrite();
  return useMutation({
    mutationFn: (body: CreateLibraryItemRequest) => api.createLibraryItem(body),
    onSuccess: (item) => after(item),
  });
}

export function useUpdateLibraryItem() {
  const after = useAfterWrite();
  return useMutation({
    mutationFn: (v: { id: string; doc: unknown; revision: number }) =>
      api.updateLibraryItem(v.id, v.doc, v.revision),
    onSuccess: (item) => after(item),
  });
}

export function useRenameLibraryItem() {
  const after = useAfterWrite();
  return useMutation({
    mutationFn: (v: { id: string; change: RenameLibraryItemRequest; revision: number }) =>
      api.renameLibraryItem(v.id, v.change, v.revision),
    onSuccess: (item) => after(item),
  });
}

export function useDeleteLibraryItem() {
  const after = useAfterWrite();
  return useMutation({
    mutationFn: (v: { id: string; revision?: number }) => api.deleteLibraryItem(v.id, v.revision),
    onSuccess: (_r, v) => after(null, v.id),
  });
}
