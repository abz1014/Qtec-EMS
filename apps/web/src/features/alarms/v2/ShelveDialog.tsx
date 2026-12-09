import { useState } from 'react';
import { Dialog } from '@/design';
import { DEFAULT_SHELVE_MINUTES, SHELVE_CHOICES, SHELVE_NOTE_MAX } from './model';

export interface ShelveDialogProps {
  /** One line naming the alarm. */
  label: string;
  busy: boolean;
  /** Message of the last failed attempt (conflict, store unavailable, network). */
  error: string | null;
  onSubmit: (minutes: number, note: string) => void;
  onClose: () => void;
}

/** Shelve confirmation: how long, and a note that says why (required, max 500). */
export function ShelveDialog({ label, busy, error, onSubmit, onClose }: ShelveDialogProps) {
  const [minutes, setMinutes] = useState<number>(DEFAULT_SHELVE_MINUTES);
  const [note, setNote] = useState('');
  const [missing, setMissing] = useState(false);
  return (
    <Dialog open onClose={onClose} title="Shelve alarm" className="alarms-ackdlg alarms-shelvedlg">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (busy) return;
          const n = note.trim();
          if (!n) return setMissing(true);
          onSubmit(minutes, n);
        }}
      >
        <p>{label}</p>
        <p className="alarms-count">
          A shelved alarm leaves the active counts and stays silent until the time is up or it is
          unshelved.
        </p>
        <label>
          <span>Shelve for</span>
          <select
            className="alarms-sel"
            value={minutes}
            onChange={(e) => setMinutes(Number(e.target.value))}
          >
            {SHELVE_CHOICES.map((c) => (
              <option key={c.minutes} value={c.minutes}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Note (required)</span>
          <textarea
            value={note}
            maxLength={SHELVE_NOTE_MAX}
            aria-required="true"
            aria-invalid={missing || undefined}
            aria-describedby={missing ? 'alarms-shelve-note-err' : undefined}
            onChange={(e) => {
              setNote(e.target.value);
              if (e.target.value.trim()) setMissing(false);
            }}
            placeholder="Why is this alarm shelved"
          />
        </label>
        {missing && (
          <p id="alarms-shelve-note-err" className="alarms-err" role="alert">
            A note is required: say why the alarm is shelved.
          </p>
        )}
        {error && (
          <p className="alarms-err" role="alert">
            {error}
          </p>
        )}
        <div className="alarms-dlg-btns">
          <button type="button" className="q-btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="q-btn primary" disabled={busy}>
            {busy ? 'Shelving...' : 'Shelve'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
