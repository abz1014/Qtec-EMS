import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LIBRARY_NAME_MAX } from '@qtech-ems/contracts';
import { Button, Dialog, Field, TextInput } from '@/design';
import { blankDashboard } from '@/features/dashboards/edit/docOps';
import '@/features/dashboards/edit/edit.css';
import { useOneAtATime } from '@/shared/lib/useOneAtATime';
import { useCreateLibraryItem } from '@/shared/library/useLibrary';
import { MY_FOLDER } from '../librarySpec';
import { writeError } from './actions';

/**
 * "New dashboard" of the library panel: a name and who can see it. Creates an empty stored dashboard and opens
 * it in edit mode. A refused or unanswered create keeps the window and the typed name; nothing is sent again.
 */
export default function NewDashboardDialog({
  canShared,
  onClose,
}: {
  canShared: boolean;
  onClose: () => void;
}) {
  const create = useCreateLibraryItem();
  const nav = useNavigate();
  const once = useOneAtATime();
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();
  // An answer that arrives after the window was closed must not move the user to another page.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const submit = async () => {
    if (!trimmed) {
      setTouched(true);
      return;
    }
    setError(null);
    try {
      const created = await create.mutateAsync({
        kind: 'dashboard',
        scope: shared && canShared ? 'shared' : 'private',
        name: trimmed,
        folder: '',
        doc: blankDashboard(trimmed),
      });
      if (!open.current) return;
      onClose();
      nav(`/dashboards/${MY_FOLDER}/${encodeURIComponent(created.id)}?edit=1`);
    } catch (err) {
      setError(writeError(err, 'create'));
    }
  };

  return (
    <Dialog open title="New dashboard" onClose={onClose}>
      <form
        className="ed-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void once(submit);
        }}
      >
        <Field label="Name" error={touched && !trimmed ? 'Enter a name' : undefined}>
          <TextInput
            value={name}
            required
            maxLength={LIBRARY_NAME_MAX}
            onChange={(e) => {
              setTouched(true);
              setName(e.target.value);
            }}
          />
        </Field>
        <fieldset className="ed-scope">
          <legend>Who can see it</legend>
          <label>
            <input
              type="radio"
              name="new-dashboard-scope"
              checked={!shared}
              onChange={() => setShared(false)}
            />
            Only me
          </label>
          <label aria-disabled={canShared ? undefined : true}>
            <input
              type="radio"
              name="new-dashboard-scope"
              disabled={!canShared}
              checked={shared}
              onChange={() => setShared(true)}
            />
            Everyone on this site{canShared ? '' : ' (engineers and admins only)'}
          </label>
        </fieldset>
        {error && (
          <p role="alert" className="q-err">
            {error}
          </p>
        )}
        <div className="ed-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!trimmed || create.isPending}>
            Create
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
