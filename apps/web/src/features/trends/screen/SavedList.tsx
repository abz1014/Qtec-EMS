import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { LibraryItemSummary } from '@qtech-ems/contracts';
import { useAuth } from '@/app/auth';
import { useLibraryWrites, writeError, SHARED_CHANGE_REASON } from '@/app/shell/library/actions';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/shared/api/client';
import { libraryKey } from '@/shared/library/useLibrary';
import { ROUTES } from './view';

/**
 * "Saved": the ready-made questions, then the user's own and the shared saved trends. A saved trend can be renamed
 * or deleted here (shared ones need the engineer role).
 */
export function SavedList({ current, onGo }: { current: string | null; onGo: () => void }) {
  const q = useQuery({
    queryKey: libraryKey('trend'),
    queryFn: ({ signal }) => api.library({ kind: 'trend' }, signal),
    staleTime: 10_000,
  });
  const { can } = useAuth();
  const writes = useLibraryWrites();
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const item = (i: LibraryItemSummary) => ({
    id: i.id,
    name: i.name,
    apiId: i.id,
    revision: i.revision,
  });
  const run = async (verb: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      setError(null);
    } catch (err) {
      setError(writeError(err, verb));
    }
  };

  const row = (i: LibraryItemSummary, shared: boolean) => {
    const allowed = shared ? can('library.write.shared') : can('library.write.private');
    const why = allowed
      ? undefined
      : shared
        ? SHARED_CHANGE_REASON
        : 'Your role cannot change library items.';
    if (renaming?.id === i.id)
      return (
        <li key={i.id} className="ts-saved">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const name = renaming.value.trim();
              setRenaming(null);
              if (name && name !== i.name)
                void run('rename', () => writes.renameItem(item(i), name));
            }}
          >
            <input
              aria-label={`Rename ${i.name}`}
              className="ts-input"
              autoFocus
              maxLength={120}
              value={renaming.value}
              onChange={(e) => setRenaming({ id: i.id, value: e.target.value })}
            />
            <button type="submit" className="ts-btn">
              Rename
            </button>
          </form>
        </li>
      );
    return (
      <li key={i.id} className="ts-saved">
        <Link
          to={`/trends/my/${encodeURIComponent(i.id)}`}
          className="ts-mi"
          aria-current={current === i.id ? 'true' : undefined}
          onClick={onGo}
        >
          {i.name}
        </Link>
        {deleting === i.id ? (
          <span className="ts-confirm">
            <span>Delete for good?</span>
            <button
              type="button"
              className="ts-btn"
              autoFocus
              onClick={() => {
                setDeleting(null);
                void run('delete', () => writes.deleteItem(item(i)));
              }}
            >
              Yes, delete
            </button>
            <button type="button" className="ts-btn" onClick={() => setDeleting(null)}>
              Keep
            </button>
          </span>
        ) : (
          <>
            <button
              type="button"
              className="ts-icon"
              aria-label={`Rename ${i.name}`}
              title={why ?? 'Rename'}
              disabled={!allowed}
              onClick={() => setRenaming({ id: i.id, value: i.name })}
            >
              ✎
            </button>
            <button
              type="button"
              className="ts-icon"
              aria-label={`Delete ${i.name}`}
              title={why ?? 'Delete'}
              disabled={!allowed}
              onClick={() => setDeleting(i.id)}
            >
              ✕
            </button>
          </>
        )}
      </li>
    );
  };

  const mine = q.data?.mine ?? [];
  const shared = q.data?.shared ?? [];
  return (
    <div className="ts-savedlist">
      <h3 className="ts-mh">Ready-made</h3>
      <ul>
        {Object.entries(ROUTES).map(([id, r]) => (
          <li key={id}>
            <Link to={`/trends/${id}`} className="ts-mi" onClick={onGo}>
              {id === 'new' ? '+ New trend' : r.title}
            </Link>
          </li>
        ))}
      </ul>
      <h3 className="ts-mh">My saved trends</h3>
      {mine.length ? (
        <ul aria-label="My saved trends">{mine.map((i) => row(i, false))}</ul>
      ) : (
        <p className="ts-hint">{q.isError ? 'Saved trends could not be loaded.' : 'None yet.'}</p>
      )}
      {shared.length > 0 && (
        <>
          <h3 className="ts-mh">Shared</h3>
          <ul aria-label="Shared trends">{shared.map((i) => row(i, true))}</ul>
        </>
      )}
      {error && (
        <p className="ts-hint" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
