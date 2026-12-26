import type { HierarchyRevisionSummary } from '@qtech-ems/contracts';
import { Button } from '@/design';
import { useAuth } from '@/app/auth';
import { fmtWhen } from '@/features/account/AccountPage';
import { SAVED_UNDER_YOUR_NAME } from '@/features/account/errors';
import type { diffNodes } from './tree';

export interface ConflictState {
  currentRevision: number;
  /** Who saved the newer revision, when the history could be read. */
  latest?: HierarchyRevisionSummary;
  /** Filled by "Review differences". */
  diff?: ReturnType<typeof diffNodes>;
}

function Names({ label, names }: { label: string; names: string[] }) {
  if (names.length === 0) return null;
  return (
    <li>
      <b>{label}:</b> {names.join(', ')}
    </li>
  );
}

/** Shown after a 409: someone else saved first. Lets the user reload, review or overwrite. */
export function ConflictPanel({
  conflict,
  editingRevision,
  busy,
  onReload,
  onReview,
  onOverwrite,
}: {
  conflict: ConflictState;
  editingRevision: number;
  busy: boolean;
  onReload: () => void;
  onReview: () => void;
  onOverwrite: () => void;
}) {
  const { latest, diff } = conflict;
  const username = useAuth().me?.user.username;
  const newest = latest && latest.revision === conflict.currentRevision ? latest : null;
  // the same name: a second send of one save, or this person's other window
  const mine = !!newest && newest.createdBy === username;
  return (
    <div role="alert" className="q-hed-notice bad" data-testid="conflict">
      <div>
        <b>{mine ? SAVED_UNDER_YOUR_NAME : 'Someone else changed this hierarchy.'}</b>{' '}
        {newest
          ? `Revision ${conflict.currentRevision} was saved by ${newest.createdBy} on ${fmtWhen(newest.createdAt)}. `
          : `The saved version is now revision ${conflict.currentRevision}. `}
        You were editing revision {editingRevision}
        {mine ? '.' : ', so nothing was saved.'}
      </div>
      {diff && (
        <ul className="m-0 list-disc pl-5 text-sm">
          <Names label="Only in your edits" names={diff.onlyMine} />
          <Names label="Only in the saved version" names={diff.onlyTheirs} />
          <Names label="Changed differently" names={diff.changed} />
          {diff.onlyMine.length + diff.onlyTheirs.length + diff.changed.length === 0 && (
            <li>Your edits are the same as the saved version.</li>
          )}
        </ul>
      )}
      <div className="q-hed-actions">
        <Button onClick={onReload} disabled={busy}>
          Reload latest (discard my edits)
        </Button>
        <Button onClick={onReview} disabled={busy}>
          Review differences
        </Button>
        <Button onClick={onOverwrite} disabled={busy}>
          Keep my edits and overwrite
        </Button>
      </div>
    </div>
  );
}
