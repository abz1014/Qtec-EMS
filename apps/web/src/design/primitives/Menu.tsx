import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';

export interface MenuItem {
  id: string;
  label: string;
  onSelect: () => void;
}

export interface MenuProps {
  label: string;
  items: MenuItem[];
}

/** Button + menu. Esc closes and returns focus to the trigger; arrows move; Tab closes. */
export function Menu({ label, items }: MenuProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();

  useEffect(() => {
    if (open) itemRefs.current[0]?.focus();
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
      const d = e.key === 'ArrowDown' ? 1 : -1;
      itemRefs.current[(i + d + items.length) % items.length]?.focus();
    } else if (e.key === 'Tab') close(false);
  };

  return (
    <span className="q-wrap">
      <button
        ref={trigger}
        type="button"
        className="q-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        {label}
      </button>
      {open && (
        <div id={id} role="menu" aria-label={label} className="q-menu">
          {items.map((it, i) => (
            <button
              key={it.id}
              ref={(el) => (itemRefs.current[i] = el)}
              role="menuitem"
              type="button"
              onKeyDown={(e) => onKey(e, i)}
              onClick={() => {
                it.onSelect();
                close();
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
