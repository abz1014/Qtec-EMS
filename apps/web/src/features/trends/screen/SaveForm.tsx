import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { TrendDoc } from '@qtech-ems/contracts';
import { useAuth } from '@/app/auth';
import { writeError } from '@/app/shell/library/actions';
import { useCreateLibraryItem, useUpdateLibraryItem } from '@/shared/library/useLibrary';

export interface Editing {
  id: string;
  name: string;
  revision: number;
  scope: 'private' | 'shared';
}

type Scope = 'private' | 'shared';

/**
 * "Save": keeps what is on screen as a saved trend, private (operators and up) or shared with the site (engineers
 * and up). A saved trend that is open can also be saved over.
 */
export function SaveForm({
  doc,
  editing,
  onSaved,
}: {
  doc: TrendDoc | null;
  editing: Editing | null;
  onSaved: (message: string) => void;
}) {
  const { can } = useAuth();
  const nav = useNavigate();
  const create = useCreateLibraryItem();
  const update = useUpdateLibraryItem();
  const [name, setName] = useState(editing ? `Copy of ${editing.name}` : '');
  const [scope, setScope] = useState<Scope>('private');
  const [error, setError] = useState<string | null>(null);
  const canPrivate = can('library.write.private');
  const canShared = can('library.write.shared');
  const canOver = editing && (editing.scope === 'shared' ? canShared : canPrivate);
  const busy = create.isPending || update.isPending;

  if (!canPrivate) return <p className="ts-hint">Your role cannot save trends.</p>;
  if (!doc) return <p className="ts-hint">Nothing is plotted yet, so there is nothing to save.</p>;
  return (
    <form
      className="ts-form"
      onSubmit={(e) => {
        e.preventDefault();
        const n = name.trim();
        if (!n) return;
        create
          .mutateAsync({ kind: 'trend', scope, name: n, folder: '', doc })
          .then((item) => {
            onSaved(`Saved as ${n}.`);
            nav(`/trends/my/${encodeURIComponent(item.id)}`);
          })
          .catch((err) => setError(writeError(err, 'save')));
      }}
    >
      {canOver && (
        <button
          type="button"
          className="ts-btn pri"
          disabled={busy}
          onClick={() =>
            update
              .mutateAsync({ id: editing.id, doc, revision: editing.revision })
              .then(() => onSaved(`Saved changes to ${editing.name}.`))
              .catch((err) => setError(writeError(err, 'save')))
          }
        >
          Save changes to {editing.name}
        </button>
      )}
      <label className="ts-fld">
        <span>Name</span>
        <input
          className="ts-input"
          aria-label="Trend name"
          data-autofocus
          value={name}
          maxLength={120}
          placeholder="e.g. Compressor last night"
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="ts-fld">
        <span>Who can see it</span>
        <select
          className="ts-input"
          value={scope}
          onChange={(e) => setScope(e.target.value as Scope)}
        >
          <option value="private">Only me</option>
          <option value="shared" disabled={!canShared}>
            Everyone on this site{canShared ? '' : ' (engineers and admins only)'}
          </option>
        </select>
      </label>
      <button type="submit" className="ts-btn" disabled={!name.trim() || busy}>
        {editing ? 'Save as new' : 'Save trend'}
      </button>
      <p className="ts-hint">
        Save keeps what you see now: the sentence, the range and any compared lines.
      </p>
      {error && (
        <p className="ts-hint" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
