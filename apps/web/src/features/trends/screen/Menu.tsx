import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

/** Everything inside a menu that arrow keys move between. */
const ITEMS = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled)';

/**
 * A button that opens a small panel. Enter or Space opens it, arrows, Home and End move inside it, Escape closes it
 * and returns to the button; a click or focus outside closes it. On a phone the panel is a full-screen sheet.
 */
export function Menu({
  label,
  name,
  trigger,
  className,
  title,
  align = 'left',
  wide = false,
  disabled = false,
  children,
}: {
  /** Accessible name of the button when its text is not enough. */
  label?: string;
  /** Name of the panel. */
  name: string;
  trigger: ReactNode;
  className: string;
  title?: string;
  align?: 'left' | 'right';
  wide?: boolean;
  disabled?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const items = panel.current?.querySelectorAll<HTMLElement>(ITEMS);
    const current = panel.current?.querySelector<HTMLElement>(
      '[data-autofocus], [aria-current="true"]',
    );
    (current ?? items?.[0])?.focus();
    const outside = (e: Event) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const at = e.target as HTMLElement;
    // text fields keep their own caret keys (Home, End), dates their own arrows
    if (at instanceof HTMLInputElement && !['checkbox', 'radio', 'search'].includes(at.type))
      return;
    if (at instanceof HTMLSelectElement) return;
    if (at instanceof HTMLInputElement && (e.key === 'Home' || e.key === 'End')) return;
    const items = [...(panel.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])];
    if (!items.length) return;
    e.preventDefault();
    const i = items.indexOf(at);
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? items.length - 1
          : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]!.focus();
  };

  return (
    <span className="ts-menu" ref={wrap}>
      <button
        type="button"
        ref={button}
        className={className}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={title}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        {trigger}
      </button>
      {open && (
        <div
          ref={panel}
          id={id}
          role="dialog"
          aria-label={name}
          className={`ts-pop ${align}${wide ? ' wide' : ''}`}
          onKeyDown={onKey}
        >
          <button type="button" className="ts-sheet-close" onClick={close}>
            Close
          </button>
          {children(close)}
        </div>
      )}
    </span>
  );
}
