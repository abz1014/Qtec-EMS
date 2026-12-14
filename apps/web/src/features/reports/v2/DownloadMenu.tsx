import { useEffect, useRef, useState } from 'react';
import type { ReportFormat } from '@qtech-ems/contracts';
import { FORMAT_LABEL } from './reportFiles';

const ORDER: ReportFormat[] = ['pdf', 'xlsx', 'csv'];

/**
 * The Download button and its menu: only the formats the server can make now. Hidden when there are none.
 * Keyboard: opening moves focus to the first item; Up, Down, Home and End move between items; Escape closes
 * and returns focus to the button; Tab away or a click outside closes.
 */
export function DownloadMenu({
  formats,
  busy,
  onPick,
}: {
  formats: readonly ReportFormat[];
  busy: boolean;
  onPick: (f: ReportFormat) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const items = () =>
    Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const list = ORDER.filter((f) => formats.includes(f));
  if (list.length === 0) return null;
  const move = (to: (i: number, n: number) => number) => {
    const all = items();
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    all[to(i, all.length)]?.focus();
  };
  return (
    <div
      className="rep-dl"
      ref={root}
      onBlur={(e) => {
        // Focus moved to another element outside the control (Tab away). A null target is not "away": Safari and
        // Firefox on Mac do not focus a button on click, and the outside-pointerdown handler covers real clicks.
        const to = e.relatedTarget as Node | null;
        if (open && to && !root.current?.contains(to)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (!open) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          setOpen(false);
          button.current?.focus();
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          move((i, n) => (i + 1) % n);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          move((i, n) => (i <= 0 ? n - 1 : i - 1));
        } else if (e.key === 'Home') {
          e.preventDefault();
          move(() => 0);
        } else if (e.key === 'End') {
          e.preventDefault();
          move((_, n) => n - 1);
        }
      }}
    >
      <button
        ref={button}
        type="button"
        className="btn-ghost"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-disabled={busy || undefined}
        onClick={() => {
          if (!busy) setOpen((o) => !o);
        }}
      >
        Download
      </button>
      {open && (
        <div className="rep-dlmenu" role="menu" aria-label="Download format">
          {list.map((f) => (
            <button
              key={f}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                button.current?.focus();
                onPick(f);
              }}
            >
              {FORMAT_LABEL[f]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
