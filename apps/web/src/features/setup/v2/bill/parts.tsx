import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/design';

/** A form with Save and Cancel; the focus goes to its first field. A refused save keeps what was typed. */
export function EditForm({
  label,
  submitLabel = 'Save',
  blocked,
  onSubmit,
  onCancel,
  children,
}: {
  label: string;
  submitLabel?: string;
  /** Why it cannot be saved yet. */
  blocked?: string;
  /** Resolves to null when saved, else the words to show. */
  onSubmit: () => Promise<string | null>;
  onCancel: () => void;
  children: ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    form.current?.querySelector<HTMLElement>('input:not([disabled])')?.focus();
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (blocked || busy) return;
    setBusy(true);
    setProblem(null);
    const failed = await onSubmit();
    // a saved form is closed by its parent; only a refused one stays
    if (failed !== null) {
      setProblem(failed);
      setBusy(false);
    }
  };
  return (
    <form ref={form} className="bill-form" aria-label={label} onSubmit={submit} noValidate>
      {children}
      {problem && (
        <p role="alert" className="k2-msg bad">
          {problem}
        </p>
      )}
      <div className="k2-actions">
        <Button type="submit" variant="primary" stableTree disabled={busy} disabledReason={blocked}>
          {busy ? 'Saving...' : submitLabel}
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

/** "Delete ...?" with the focus on the yes button. */
export function ConfirmDelete({
  question,
  onYes,
  onNo,
}: {
  question: string;
  onYes: () => Promise<string | null>;
  onNo: () => void;
}) {
  const yes = useRef<HTMLButtonElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => yes.current?.focus(), []);
  return (
    <div className="bill-confirm" role="group" aria-label={question}>
      <p>{question}</p>
      {problem && (
        <p role="alert" className="k2-msg bad">
          {problem}
        </p>
      )}
      <Button ref={yes} size="sm" variant="primary" onClick={async () => setProblem(await onYes())}>
        Yes, delete
      </Button>{' '}
      <Button size="sm" onClick={onNo}>
        Keep
      </Button>
    </div>
  );
}

/**
 * Which form is open in a card (one at a time). Closing it gives the focus back to the button that opened it
 * (`data-focus`), or to the card's heading when that button is gone.
 */
export function useOpenForm() {
  const [open, setOpen] = useState<string | null>(null);
  const card = useRef<HTMLElement>(null);
  const back = useRef<string | null>(null);
  useEffect(() => {
    if (open !== null || back.current === null) return;
    const el =
      card.current?.querySelector<HTMLElement>(`[data-focus="${back.current}"]`) ??
      card.current?.querySelector<HTMLElement>('h2');
    el?.focus();
    back.current = null;
  }, [open]);
  return {
    open,
    card,
    show(key: string) {
      back.current = key;
      setOpen(key);
    },
    /** A save that answers late closes its own form only, never one opened since. */
    close(key: string) {
      setOpen((now) => (now === key ? null : now));
    },
  };
}
