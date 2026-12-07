import { useState } from 'react';
import { Dialog } from '@/design';

export interface AckDialogProps {
  /** Alarms this call acknowledges (1 = single, more = "Acknowledge all shown"). */
  count: number;
  /** One line naming the alarm when `count` is 1. */
  label?: string;
  busy: boolean;
  /** Message of the last failed attempt (conflict, not found, network). */
  error: string | null;
  onSubmit: (note: string) => void;
  onClose: () => void;
}

/** Acknowledge confirmation with an optional note (max 500). */
export function AckDialog({ count, label, busy, error, onSubmit, onClose }: AckDialogProps) {
  const [note, setNote] = useState('');
  return (
    <Dialog
      open
      onClose={onClose}
      title={count === 1 ? 'Acknowledge alarm' : `Acknowledge ${count} alarms`}
      className="alarms-ackdlg"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) onSubmit(note.trim());
        }}
      >
        <p>{count === 1 ? (label ?? 'This alarm') : `All ${count} unacknowledged alarms shown.`}</p>
        <label>
          <span>Note (optional)</span>
          <textarea
            value={note}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
            placeholder="What was checked or done"
          />
        </label>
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
            {busy ? 'Acknowledging...' : 'Acknowledge'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
