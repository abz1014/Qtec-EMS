import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';

export interface GadgetMenuItem {
  id: string;
  label: string;
  onSelect: () => void;
  /** Why the item is unavailable. The item stays focusable and the reason is read out. */
  disabledReason?: string;
}

/**
 * Gadget "more" menu. Same behaviour as the Menu primitive (Esc closes and refocuses the trigger, arrows
 * move, Tab closes) plus items that are disabled with a visible reason, which the primitive does not support.
 */
export function GadgetMenu({ label, items }: { label: string; items: GadgetMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();

  useEffect(() => {
    if (open) refs.current[0]?.focus();
  }, [open]);

  const close = (restore = true) => {
    setOpen(false);
    if (restore) trigger.current?.focus();
  };
  const onKey = (e: KeyboardEvent, i: number) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      refs.current[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    } else if (e.key === 'Tab') close(false);
  };

  return (
    <span className="q-wrap">
      <button
        ref={trigger}
        type="button"
        className="q-btn ghost sm"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={label}
        onClick={() => setOpen((o) => !o)}
      >
        <span aria-hidden="true">⋯</span>
      </button>
      {open && (
        <div id={id} role="menu" aria-label={label} className="q-menu gx-menu">
          {items.map((it, i) => (
            <button
              key={it.id}
              ref={(el) => (refs.current[i] = el)}
              role="menuitem"
              type="button"
              aria-disabled={it.disabledReason ? true : undefined}
              aria-describedby={it.disabledReason ? `${id}-${it.id}` : undefined}
              onKeyDown={(e) => onKey(e, i)}
              onClick={() => {
                if (it.disabledReason) return;
                it.onSelect();
                close();
              }}
            >
              {it.label}
              {it.disabledReason && (
                <span id={`${id}-${it.id}`} className="gx-why">
                  {it.disabledReason}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
