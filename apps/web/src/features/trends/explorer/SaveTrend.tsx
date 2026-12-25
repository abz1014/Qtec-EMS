import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/app/auth';
import { writeError } from '@/app/shell/library/actions';
import { useCreateLibraryItem, useUpdateLibraryItem } from '@/shared/library/useLibrary';
import type { TrendDoc } from '@qtech-ems/contracts';
import { useOneAtATime } from '@/shared/lib/useOneAtATime';

type Scope = 'private' | 'shared';

/**
 * "Save as trend": stores the plotted chart as a trend in the library, private (operators and up) or shared with
 * the site (engineers and up). With `editing` (a saved trend opened with Edit in builder) "Save changes" replaces it.
 */
export function SaveTrend({
  doc,
  disabledReason,
  editing,
}: {
  doc: TrendDoc | null;
  /** Why saving is not possible right now (nothing plotted, three units), shown as the button's tooltip. */
  disabledReason: string | null;
  editing: { id: string; name: string; revision: number } | null;
}) {
  const { can } = useAuth();
  const nav = useNavigate();
  const create = useCreateLibraryItem();
  const update = useUpdateLibraryItem();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('New trend');
  const [scope, setScope] = useState<Scope>('private');
  const [msg, setMsg] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const canPrivate = can('library.write.private');
  const canShared = can('library.write.shared');
  const reason = !canPrivate
    ? 'Your role cannot save trends.'
    : (disabledReason ?? (doc ? null : 'Nothing is plotted yet.'));
  const busy = create.isPending || update.isPending;

  const close = () => {
    setOpen(false);
    opener.current?.focus();
  };
  const once = useOneAtATime();
  const save = async () => {
    const n = name.trim();
    if (!doc || !n) return;
    try {
      const item = await create.mutateAsync({ kind: 'trend', scope, name: n, folder: '', doc });
      setOpen(false);
      nav(`/trends/my/${encodeURIComponent(item.id)}`);
    } catch (err) {
      setMsg({ kind: 'error', text: writeError(err, 'save') });
    }
  };
  const saveOver = async () => {
    if (!doc || !editing) return;
    try {
      await update.mutateAsync({ id: editing.id, doc, revision: editing.revision });
      setMsg({ kind: 'ok', text: `Saved changes to ${editing.name}.` });
    } catch (err) {
      setMsg({ kind: 'error', text: writeError(err, 'save') });
    }
  };

  return (
    <span className="trx-save">
      {editing && (
        <button
          type="button"
          className="trends-btn"
          disabled={reason !== null || busy}
          title={reason ?? `Replace ${editing.name} with this chart`}
          onClick={() => void once(saveOver)}
        >
          Save changes
        </button>
      )}
      <button
        type="button"
        className="trends-btn"
        ref={opener}
        disabled={reason !== null || busy}
        title={reason ?? 'Save this chart as a trend'}
        onClick={() => {
          setMsg(null);
          setOpen(true);
        }}
      >
        Save as trend
      </button>
      {open && (
        <form
          className="trx-saveform"
          aria-label="Save as trend"
          onSubmit={(e) => {
            e.preventDefault();
            void once(save);
          }}
        >
          <label className="trends-fld">
            <span>Name</span>
            <input
              className="trends-name"
              aria-label="Trend name"
              value={name}
              maxLength={120}
              autoFocus
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') close();
              }}
            />
          </label>
          <label className="trends-fld">
            <span>Who can see it</span>
            <select
              className="g-select"
              value={scope}
              onChange={(e) => setScope(e.target.value as Scope)}
            >
              <option value="private">Only me</option>
              <option value="shared" disabled={!canShared}>
                Everyone on this site{canShared ? '' : ' (engineers and admins only)'}
              </option>
            </select>
          </label>
          <button type="submit" className="trends-btn primary" disabled={!name.trim() || busy}>
            Save
          </button>
          <button type="button" className="trends-btn" onClick={close}>
            Cancel
          </button>
        </form>
      )}
      {msg && (
        <span
          className={msg.kind === 'error' ? 'trends-warn' : 'trends-ok'}
          role={msg.kind === 'error' ? 'alert' : 'status'}
        >
          {msg.text}
        </span>
      )}
    </span>
  );
}
