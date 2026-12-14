import { useEffect, useRef, useState } from 'react';
import type { ReportFormat } from '@qtech-ems/contracts';
import { FORMAT_LABEL } from './reportFiles';

const ORDER: ReportFormat[] = ['pdf', 'xlsx', 'csv'];

/** The Download button and its menu: only the formats the server can make now. Hidden when there are none. */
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
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
  const list = ORDER.filter((f) => formats.includes(f));
  if (list.length === 0) return null;
  return (
    <div
      className="rep-dl"
      ref={root}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setOpen(false);
      }}
    >
      <button
        type="button"
        className="btn-ghost"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busy}
        onClick={() => setOpen((o) => !o)}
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
