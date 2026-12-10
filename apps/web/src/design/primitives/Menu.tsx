import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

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

/** Closes the menu that is open now, without moving focus (only one menu is open at a time). */
let closeOpenMenu: (() => void) | null = null;

/**
 * Button + menu. Esc closes and returns focus to the trigger; arrows move; Tab closes. A click outside closes it,
 * and so does opening another menu. Near the bottom of a `.alarms-scroll` list (or of the window) it opens upward.
 * Items with a `disabledReason` stay focusable, do nothing, and show why.
 */
export function Menu({ label, items, icon, alignEnd }: MenuProps) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();

  useEffect(() => {
    if (open) itemRefs.current[0]?.focus();
  }, [open]);

  // Flip upward when the menu would run past the bottom of its scroll area and there is room above the trigger.
  useLayoutEffect(() => {
    if (!open) {
      setUp(false);
      return;
    }
    const box = panel.current?.getBoundingClientRect();
    const from = trigger.current?.getBoundingClientRect();
    if (!box || !from) return;
    const area = trigger.current?.closest('.alarms-scroll')?.getBoundingClientRect();
    const top = area?.top ?? 0;
    const bottom = area?.bottom ?? window.innerHeight;
    setUp(box.bottom > bottom && from.top - box.height >= top);
  }, [open]);

  // One menu at a time; a press outside it, or Escape anywhere, closes it.
  useEffect(() => {
    if (!open) return;
    const me = () => setOpen(false);
    closeOpenMenu?.();
    closeOpenMenu = me;
    const onDown = (e: Event) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onEsc = (e: globalThis.KeyboardEvent) => {
      // Escape inside the panel is handled by the item (it is already prevented); this covers focus elsewhere.
      if (e.key !== 'Escape' || e.defaultPrevented || panel.current?.contains(e.target as Node))
        return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('touchstart', onDown, true);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('touchstart', onDown, true);
      document.removeEventListener('keydown', onEsc);
      if (closeOpenMenu === me) closeOpenMenu = null;
    };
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
    <span className="q-wrap" ref={wrap}>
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
        <div
          id={id}
          ref={panel}
          role="menu"
          aria-label={label}
          className={`q-menu${alignEnd ? ' end' : ''}${up ? ' up' : ''}`}
        >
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
