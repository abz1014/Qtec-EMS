import { useEffect, useRef, useState, type ReactNode } from 'react';

export interface PopItem {
  label: string;
  onClick?: () => void;
  danger?: boolean;
  sep?: boolean;
  /** Shown but inert until the feature lands. */
  disabled?: boolean;
  /** Tooltip, used to say why an entry is disabled. */
  title?: string;
}

/** Mockup `.ctxmenu`: a small popup anchored under its trigger; closes on outside click and Escape. */
export function PopMenu({
  items,
  label,
  trigger,
  triggerClass,
  align = 'right',
}: {
  items: PopItem[];
  label: string;
  trigger: ReactNode;
  triggerClass: string;
  align?: 'left' | 'right';
}) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!pos) return;
    const away = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node))
        setPos(null);
    };
    document.addEventListener('mousedown', away);
    menu.current?.querySelector<HTMLElement>('button:not([disabled])')?.focus();
    return () => {
      document.removeEventListener('mousedown', away);
    };
  }, [pos]);

  const close = (refocus: boolean) => {
    setPos(null);
    if (refocus) btn.current?.focus();
  };

  const onMenuKey = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    const items = [
      ...(menu.current?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? []),
    ];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => {
      e.preventDefault();
      items[(n + items.length) % items.length]?.focus();
    };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i < 0 ? items.length - 1 : i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(items.length - 1);
    else if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'Tab') close(false);
  };

  const open = () => {
    const r = btn.current!.getBoundingClientRect();
    const w = 170;
    setPos({
      top: r.bottom + 2,
      left: Math.max(
        4,
        Math.min(window.innerWidth - w - 4, align === 'right' ? r.right - w : r.left),
      ),
    });
  };

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={triggerClass}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={pos !== null}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'ArrowDown' && !pos) {
            e.preventDefault();
            open();
          } else if (e.key === 'Escape' && pos) {
            // Focus can stay here when every entry is disabled.
            e.preventDefault();
            close(true);
          }
        }}
        onClick={(e) => {
          e.stopPropagation();
          if (pos) setPos(null);
          else open();
        }}
      >
        {trigger}
      </button>
      {pos && (
        <div
          ref={menu}
          role="menu"
          aria-label={label}
          className="ctxmenu"
          style={{ top: pos.top, left: pos.left }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={onMenuKey}
        >
          {items.map((it, i) =>
            it.sep ? (
              <div key={i} className="sep" role="separator" />
            ) : (
              <button
                key={i}
                type="button"
                role="menuitem"
                disabled={it.disabled}
                title={it.title}
                className={it.danger ? 'danger' : undefined}
                onClick={() => {
                  close(true);
                  it.onClick?.();
                }}
              >
                {it.label}
              </button>
            ),
          )}
        </div>
      )}
    </>
  );
}
