import { useEffect, useRef, useState } from 'react';
import { LIBRARY_FOLDER_MAX } from '@qtech-ems/contracts';
import { Button, Dialog, Field, TextInput } from '@/design';
import '@/features/dashboards/edit/edit.css';
import { useOneAtATime } from '@/shared/lib/useOneAtATime';
import type { LibItem } from '../librarySpec';
import { useLibraryWrites, writeError } from './actions';
import { folderKey, folderToSend, isReservedFolder, reservedFolderText } from './folders';

/**
 * "Move to folder" of a stored dashboard: no folder, an existing one, or a new name. A refused or unanswered
 * move keeps the window and the choice; nothing is sent again.
 */
export default function MoveToFolderDialog({
  item,
  folders,
  onClose,
}: {
  item: LibItem;
  folders: readonly string[];
  onClose: () => void;
}) {
  const { moveItem } = useLibraryWrites();
  const once = useOneAtATime();
  const from = item.folder ?? '';
  /** An existing folder, '' for none, or null for the new name typed below. */
  const [choice, setChoice] = useState<string | null>(from);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // An answer that arrives after the window was closed must not close another window or show anything.
  const open = useRef(true);
  const chosen = useRef<HTMLInputElement>(null);
  useEffect(() => {
    open.current = true;
    // after the window's own focus: start on the folder the dashboard is in
    chosen.current?.focus();
    return () => {
      open.current = false;
    };
  }, []);

  const reserved = choice === null && isReservedFolder(typed);
  const target = choice ?? folderToSend(typed, folders);
  const blank = choice === null && !target;
  const ready = !reserved && !blank && folderKey(target) !== folderKey(from);

  const submit = async () => {
    if (!ready) return;
    setError(null);
    setBusy(true);
    try {
      await moveItem(item, target);
      if (open.current) onClose();
    } catch (err) {
      if (open.current) setError(writeError(err, 'move'));
    } finally {
      if (open.current) setBusy(false);
    }
  };

  const radio = (value: string | null, label: string) => (
    <label key={value === null ? ' new' : value}>
      <input
        ref={value === from ? chosen : undefined}
        type="radio"
        name="move-folder"
        checked={choice === value}
        onChange={() => setChoice(value)}
      />
      {label}
    </label>
  );

  return (
    <Dialog open title="Move to folder" onClose={onClose}>
      <form
        className="ed-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void once(submit);
        }}
      >
        <fieldset className="ed-scope">
          <legend>Folder for &quot;{item.name}&quot;</legend>
          {radio('', 'My Dashboards (no folder)')}
          {folders.map((f) => radio(f, f))}
          {radio(null, 'New folder')}
        </fieldset>
        <Field label="New folder name" error={reserved ? reservedFolderText(typed) : undefined}>
          <TextInput
            value={typed}
            maxLength={LIBRARY_FOLDER_MAX}
            onChange={(e) => {
              setTyped(e.target.value);
              setChoice(null);
            }}
          />
        </Field>
        {error && (
          <p role="alert" className="q-err">
            {error}
          </p>
        )}
        <div className="ed-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!ready || busy}>
            Move
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
