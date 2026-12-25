import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Dialog } from '@/design';
import { useAuth } from '@/app/auth';
import { writeError } from '@/app/shell/library/actions';
import { useCreateLibraryItem } from '@/shared/library/useLibrary';
import type { AlarmsPageDef, ToolbarState } from '../model';
import { toolbarToDoc } from './api';
import { useOneAtATime } from '@/shared/lib/useOneAtATime';

const NO_WRITE = 'Your role cannot save views';

/**
 * "Save view" of the alarm toolbar: stores the toolbar as an `alarm_view` library item (private; shared when the
 * role may write shared items) and opens it at `/alarms/views/:id`.
 */
export function SaveViewButton({
  page,
  toolbar,
  sourceIds,
}: {
  page: AlarmsPageDef;
  toolbar: ToolbarState;
  sourceIds: readonly string[];
}) {
  const { can } = useAuth();
  const canPrivate = can('library.write.private');
  const canShared = can('library.write.shared');
  const create = useCreateLibraryItem();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const check = toolbarToDoc(page, toolbar, sourceIds);
  const doc = check.ok ? check.doc : null;
  const reason = !canPrivate ? NO_WRITE : check.ok ? null : check.reason;

  const close = () => {
    setOpen(false);
    setError(null);
    opener.current?.focus();
  };
  const once = useOneAtATime();
  const submit = async () => {
    const trimmed = name.trim();
    if (!doc || !trimmed) return;
    setError(null);
    try {
      const created = await create.mutateAsync({
        kind: 'alarm_view',
        scope: shared && canShared ? 'shared' : 'private',
        name: trimmed,
        folder: '',
        doc,
      });
      setOpen(false);
      nav(`/alarms/views/${encodeURIComponent(created.id)}`);
    } catch (err) {
      setError(writeError(err, 'save'));
    }
  };

  return (
    <>
      <button
        type="button"
        ref={opener}
        className="alarms-btn"
        aria-haspopup="dialog"
        disabled={!canPrivate || !doc}
        title={reason ?? 'Save the current filter as a view'}
        aria-describedby={reason ? 'alarms-save-reason' : undefined}
        onClick={() => {
          setName('');
          setShared(false);
          setOpen(true);
        }}
      >
        Save view
      </button>
      {reason && (
        <span id="alarms-save-reason" className="alarms-count" role="status">
          {reason}
        </span>
      )}
      <Dialog open={open} onClose={close} title="Save view">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void once(submit);
          }}
        >
          <label style={{ display: 'block', marginBottom: 10 }}>
            <span style={{ display: 'block', fontSize: 12, marginBottom: 3 }}>Name</span>
            <input
              className="alarms-search"
              style={{ width: '100%' }}
              aria-label="View name"
              value={name}
              maxLength={120}
              autoFocus
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <fieldset style={{ border: 0, padding: 0, margin: '0 0 10px' }}>
            <legend style={{ fontSize: 12, marginBottom: 3 }}>Visible to</legend>
            <label style={{ marginRight: 14 }}>
              <input
                type="radio"
                name="view-scope"
                checked={!shared}
                onChange={() => setShared(false)}
              />{' '}
              Only me
            </label>
            <label title={canShared ? undefined : 'Sharing a view needs an engineer'}>
              <input
                type="radio"
                name="view-scope"
                checked={shared}
                disabled={!canShared}
                onChange={() => setShared(true)}
              />{' '}
              Everyone on this site
            </label>
          </fieldset>
          {error && (
            <div className="alarms-count" role="alert" style={{ color: 'var(--danger, #b3261e)' }}>
              {error}
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
            <button type="button" className="q-btn ghost" onClick={close}>
              Cancel
            </button>
            <button
              type="submit"
              className="q-btn primary"
              disabled={!name.trim() || create.isPending}
            >
              Save
            </button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
