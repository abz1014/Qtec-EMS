import { useState } from 'react';
import type { LibraryScope } from '@qtech-ems/contracts';
import { Button, Dialog, DisabledReason, Field, TextInput } from '@/design';
import './edit.css';

export interface SaveAsValues {
  name: string;
  folder: string;
  scope: LibraryScope;
}

export const SHARED_DENIED = 'Only engineers and admins can save shared dashboards.';

/** "Save as…": name, optional folder and My (private) or Shared. Shared is disabled with a reason for operators. */
export function SaveAsDialog({
  open,
  initialName,
  canShared,
  busy,
  error,
  onCancel,
  onSave,
}: {
  open: boolean;
  initialName: string;
  canShared: boolean;
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onSave: (v: SaveAsValues) => void;
}) {
  return open ? (
    <SaveAsForm
      initialName={initialName}
      canShared={canShared}
      busy={busy}
      error={error}
      onCancel={onCancel}
      onSave={onSave}
    />
  ) : null;
}

function SaveAsForm({
  initialName,
  canShared,
  busy,
  error,
  onCancel,
  onSave,
}: Omit<Parameters<typeof SaveAsDialog>[0], 'open'>) {
  const [name, setName] = useState(initialName);
  const [folder, setFolder] = useState('');
  const [scope, setScope] = useState<LibraryScope>('private');
  const [touched, setTouched] = useState(false);
  const trimmed = name.trim();
  return (
    <Dialog open title="Save as…" onClose={onCancel}>
      <form
        className="ed-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (trimmed && !busy) onSave({ name: trimmed, folder: folder.trim(), scope });
        }}
      >
        <Field label="Name" error={touched && !trimmed ? 'Enter a name' : undefined}>
          <TextInput
            value={name}
            maxLength={200}
            onChange={(e) => {
              setTouched(true);
              setName(e.target.value);
            }}
          />
        </Field>
        <Field label="Folder (optional)">
          <TextInput value={folder} maxLength={200} onChange={(e) => setFolder(e.target.value)} />
        </Field>
        <fieldset className="ed-scope">
          <legend>Save to</legend>
          <label>
            <input
              type="radio"
              name="scope"
              checked={scope === 'private'}
              onChange={() => setScope('private')}
            />
            My dashboards (only you)
          </label>
          <DisabledReason reason={canShared ? undefined : SHARED_DENIED}>
            <label aria-disabled={canShared ? undefined : true}>
              <input
                type="radio"
                name="scope"
                disabled={!canShared}
                checked={scope === 'shared'}
                onChange={() => setScope('shared')}
              />
              Shared (everyone on the site)
            </label>
          </DisabledReason>
        </fieldset>
        {error && (
          <p role="alert" className="q-err">
            {error}
          </p>
        )}
        <div className="ed-actions">
          <Button onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!trimmed || busy}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Rename and move to a folder. */
export function RenameDialog({
  open,
  name,
  folder,
  busy,
  error,
  onCancel,
  onSave,
}: {
  open: boolean;
  name: string;
  folder: string;
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onSave: (v: { name: string; folder: string }) => void;
}) {
  return open ? (
    <RenameForm
      name={name}
      folder={folder}
      busy={busy}
      error={error}
      onCancel={onCancel}
      onSave={onSave}
    />
  ) : null;
}

function RenameForm({
  name: initialName,
  folder: initialFolder,
  busy,
  error,
  onCancel,
  onSave,
}: Omit<Parameters<typeof RenameDialog>[0], 'open'>) {
  const [name, setName] = useState(initialName);
  const [folder, setFolder] = useState(initialFolder);
  const trimmed = name.trim();
  return (
    <Dialog open title="Rename dashboard" onClose={onCancel}>
      <form
        className="ed-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (trimmed && !busy) onSave({ name: trimmed, folder: folder.trim() });
        }}
      >
        <Field label="Name" error={trimmed ? undefined : 'Enter a name'}>
          <TextInput value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Folder (optional)">
          <TextInput value={folder} maxLength={200} onChange={(e) => setFolder(e.target.value)} />
        </Field>
        {error && (
          <p role="alert" className="q-err">
            {error}
          </p>
        )}
        <div className="ed-actions">
          <Button onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!trimmed || busy}>
            Rename
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function ConfirmDeleteDialog({
  open,
  name,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  name: string;
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} title="Delete dashboard?" onClose={onCancel}>
      <p className="ed-dialog-text">
        “{name}” will be removed from the library. This cannot be undone from the app.
      </p>
      {error && (
        <p role="alert" className="q-err">
          {error}
        </p>
      )}
      <div className="ed-actions">
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" disabled={busy} onClick={onConfirm}>
          Delete
        </Button>
      </div>
    </Dialog>
  );
}

export type ConflictAction = 'save' | 'rename' | 'delete';

const VERB: Record<ConflictAction, string> = {
  save: 'save your changes',
  rename: 'rename it',
  delete: 'delete it',
};
const OVERWRITE: Record<ConflictAction, string> = {
  save: 'Overwrite with my changes',
  rename: 'Rename anyway',
  delete: 'Delete anyway',
};

/**
 * 409 handling. `currentRevision` null means the item was deleted meanwhile: the only choices are to
 * keep the work as a new item or to close. Otherwise: reload the latest version (dropping local edits
 * for a save) or overwrite it.
 */
export function ConflictDialog({
  action,
  currentRevision,
  busy,
  onReload,
  onOverwrite,
  onSaveAsNew,
  onCancel,
}: {
  action: ConflictAction | null;
  currentRevision: number | null;
  busy?: boolean;
  onReload: () => void;
  onOverwrite: () => void;
  onSaveAsNew: () => void;
  onCancel: () => void;
}) {
  const deleted = currentRevision === null;
  return (
    <Dialog open={action !== null} title="Changed by someone else" onClose={onCancel}>
      {action && (
        <>
          <p className="ed-dialog-text">
            {deleted
              ? `This dashboard was deleted by someone else, so you cannot ${VERB[action]}.`
              : `Someone else changed this dashboard after you opened it, so you cannot ${VERB[action]} without choosing what to keep.`}
          </p>
          <div className="ed-actions">
            <Button onClick={onCancel}>Cancel</Button>
            {deleted ? (
              action === 'save' && (
                <Button variant="primary" onClick={onSaveAsNew}>
                  Save as new…
                </Button>
              )
            ) : (
              <>
                <Button onClick={onReload}>
                  {action === 'save' ? 'Reload latest (discard my changes)' : 'Reload latest'}
                </Button>
                <Button variant="primary" disabled={busy} onClick={onOverwrite}>
                  {OVERWRITE[action]}
                </Button>
              </>
            )}
          </div>
        </>
      )}
    </Dialog>
  );
}
