import { useEffect, useRef } from 'react';
import type { DashboardDoc } from '@qtech-ems/contracts';
import { ApiError } from '@/shared/api/client';
import { lostAnswerText } from '@/shared/api/lostAnswer';
import { conflictOf } from '@/shared/library/useLibrary';

/** What a Save stored. */
export interface StoredSave {
  id: string;
  doc: DashboardDoc;
  revision: number;
}

const listeners = new Set<(s: StoredSave) => void>();

/** A Save succeeded after its edit was left: an edit of that dashboard opened since then may take it over. */
export const announceLateSave = (s: StoredSave) => listeners.forEach((take) => take(s));

export function useLateSave(id: string, take: (s: StoredSave) => void) {
  const latest = useRef(take);
  latest.current = take;
  useEffect(() => {
    const listener = (s: StoredSave) => {
      if (s.id === id) latest.current(s);
    };
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, [id]);
}

/** `conflictOf` for a Save: 404 means the dashboard was deleted before the Save got there. */
const saveConflictOf = (e: unknown) =>
  e instanceof ApiError && e.status === 404 ? { currentRevision: null } : conflictOf(e);

/** The message inside the editor whose Save failed. */
export function editorFailureText(e: unknown): string {
  const c = saveConflictOf(e);
  if (!c) return lostAnswerText(e) ?? 'Could not save this dashboard.';
  return c.currentRevision === null
    ? 'This dashboard was deleted elsewhere.'
    : 'This dashboard was changed elsewhere. Reload it, then edit again.';
}

/** The message once that editor is gone; it names the dashboard. */
export function leftFailureText(name: string, e: unknown): string {
  const c = saveConflictOf(e);
  if (c)
    return `"${name}" could not be saved. It was ${c.currentRevision === null ? 'deleted' : 'changed'} elsewhere.`;
  // the session ended: the Save was refused, so no "we do not know"
  const lost = e instanceof ApiError && e.status === 401 ? null : lostAnswerText(e);
  return lost ? `"${name}": ${lost}` : `"${name}" could not be saved.`;
}
