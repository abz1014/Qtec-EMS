import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/design';

/** A form with Save and Cancel; the focus goes to its first field. A refused save keeps what was typed. */
export function EditForm({
  label,
  submitLabel = 'Save',
  blocked,
  onBlocked,
  onSubmit,
  onCancel,
  children,
}: {
  label: string;
  submitLabel?: string;
  /** True while a field is wrong: Save then only shows what is wrong. */
  blocked?: boolean;
  onBlocked?: () => void;
  /** Resolves to null when saved, else the words to show. */
  onSubmit: () => Promise<string | null>;
  onCancel: () => void;
  children: ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    form.current?.querySelector<HTMLElement>('input:not([disabled])')?.focus();
  }, []);
  useEffect(() => {
    if (problem) message.current?.focus();
  }, [problem]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (blocked) return onBlocked?.();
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
        <p ref={message} tabIndex={-1} role="alert" className="k2-msg bad">
          {problem}
        </p>
      )}
      <div className="k2-actions">
        <Button type="submit" variant="primary" stableTree disabled={busy}>
          {busy ? 'Saving...' : submitLabel}
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

/**
 * "Delete ...?" with the focus on the yes button. `revision` is the one of when the question was asked; it moves on
 * only after somebody else's change was said.
 */
export function ConfirmDelete({
  question,
  revision,
  onYes,
  onNo,
}: {
  question: string;
  revision?: number;
  onYes: (
    revision: number | undefined,
    onStale: (revision: number) => void,
  ) => Promise<string | null>;
  onNo: () => void;
}) {
  const yes = useRef<HTMLButtonElement>(null);
  const message = useRef<HTMLParagraphElement>(null);
  const [asked, setAsked] = useState(revision);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => yes.current?.focus(), []);
  useEffect(() => {
    if (problem) message.current?.focus();
  }, [problem]);
  return (
    <div className="bill-confirm" role="group" aria-label={question}>
      <p>{question}</p>
      {problem && (
        <p ref={message} tabIndex={-1} role="alert" className="k2-msg bad">
          {problem}
        </p>
      )}
      <Button
        ref={yes}
        size="sm"
        variant="primary"
        onClick={async () => setProblem(await onYes(asked, setAsked))}
      >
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
 * (`data-focus`), or to the card's heading when that button is gone. `focus` names another target.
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
    close(key: string, focus?: string) {
      if (focus) back.current = focus;
      setOpen((now) => (now === key ? null : now));
    },
  };
}
