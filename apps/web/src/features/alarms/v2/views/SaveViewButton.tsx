import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Dialog } from '@/design';
import { useAuth } from '@/app/auth';
import { NO_VIEW_REASON, OPEN_SAVE_VIEW, writeError } from '@/app/shell/library/actions';
import { useCreateLibraryItem } from '@/shared/library/useLibrary';
import type { AlarmsPageDef, ToolbarState } from '../model';
import { toolbarToDoc } from './api';
import { useOneAtATime } from '@/shared/lib/useOneAtATime';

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
  const reasonText = useRef<HTMLSpanElement>(null);
  /** Where focus goes on close when the window was not opened by this button. */
  const returnTo = useRef<HTMLElement | null>(null);
  /** Counts openings, closes and the unmount: an answer counts only for the opening that sent it. */
  const opening = useRef(0);
  useEffect(
    () => () => {
      opening.current += 1;
    },
    [],
  );
  const check = toolbarToDoc(page, toolbar, sourceIds);
  const doc = check.ok ? check.doc : null;
  const reason = !canPrivate ? NO_VIEW_REASON : check.ok ? null : check.reason;

  const openWindow = (from: Element | null) => {
    returnTo.current = from instanceof HTMLElement ? from : null;
    setName('');
    setShared(false);
    opening.current += 1;
    create.reset(); // a write still running from an earlier opening must not keep Save off
    setOpen(true);
  };
  const close = () => {
    opening.current += 1;
    setOpen(false);
    setError(null);
    (returnTo.current?.isConnected ? returnTo.current : opener.current)?.focus();
  };

  // The library's "New view" asks through the navigation state, which is cleared at once: a reload or Back
  // must not open the window again.
  const location = useLocation();
  const asked = Boolean((location.state as Record<string, unknown> | null)?.[OPEN_SAVE_VIEW]);
  useEffect(() => {
    if (!asked) return;
    const { pathname, search, hash } = location;
    nav({ pathname, search, hash }, { replace: true, state: null });
    if (canPrivate && doc) openWindow(document.activeElement);
    else reasonText.current?.focus();
    // only a new request runs this
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);
  const once = useOneAtATime();
  const submit = async () => {
    const trimmed = name.trim();
    if (!doc || !trimmed) return;
    setError(null);
    const sentBy = opening.current;
    try {
      const created = await create.mutateAsync({
        kind: 'alarm_view',
        scope: shared && canShared ? 'shared' : 'private',
        name: trimmed,
        folder: '',
        doc,
      });
      if (opening.current !== sentBy) return;
      setOpen(false);
      nav(`/alarms/views/${encodeURIComponent(created.id)}`);
    } catch (err) {
      if (opening.current !== sentBy) return;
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
        onClick={() => openWindow(null)}
      >
        Save view
      </button>
      {reason && (
        <span
          ref={reasonText}
          id="alarms-save-reason"
          className="alarms-count"
          role="status"
          tabIndex={-1}
        >
          {reason}
        </span>
      )}
      <Dialog open={open} onClose={close} title="Save view">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            // by opening: a slow earlier write must not swallow this one
            void once(submit, String(opening.current));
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
