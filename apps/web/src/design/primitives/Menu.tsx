import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

export interface MenuItem {
  id: string;
  label: string;
  onSelect: () => void;
  /** Why the item is unavailable. The item stays focusable, shows the reason and announces it. */
  disabledReason?: string;
}

export interface MenuProps {
  label: string;
  items: MenuItem[];
  /** Compact icon-only trigger (ghost, small). `label` becomes its accessible name. */
  icon?: ReactNode;
  /** Open the menu aligned to the trigger's right edge (for triggers at the end of a row). */
  alignEnd?: boolean;
}

/**
 * Button + menu. Esc closes and returns focus to the trigger; arrows move; Tab closes.
 * Items with a `disabledReason` stay focusable, do nothing, and show why.
 */
export function Menu({ label, items, icon, alignEnd }: MenuProps) {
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
        className={icon ? 'q-btn ghost sm' : 'q-btn'}
        aria-label={icon ? label : undefined}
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
        {icon ? <span aria-hidden="true">{icon}</span> : label}
      </button>
      {open && (
        <div id={id} role="menu" aria-label={label} className={alignEnd ? 'q-menu end' : 'q-menu'}>
          {items.map((it, i) => (
            <button
              key={it.id}
              ref={(el) => (itemRefs.current[i] = el)}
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
                <span id={`${id}-${it.id}`} className="q-menu-why">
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
