import { useEffect, useRef, useState, type ReactNode } from 'react';

export interface PopItem {
  label: string;
  onClick?: () => void;
  danger?: boolean;
  sep?: boolean;
  /** Shown but inert until the feature lands. */
  disabled?: boolean;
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
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPos(null);
        btn.current?.focus();
      }
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key);
    menu.current?.querySelector<HTMLElement>('button:not([disabled])')?.focus();
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', key);
    };
  }, [pos]);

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
        onKeyDown={(e) => e.stopPropagation()}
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
          onKeyDown={(e) => e.stopPropagation()}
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
                className={it.danger ? 'danger' : undefined}
                onClick={() => {
                  setPos(null);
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
