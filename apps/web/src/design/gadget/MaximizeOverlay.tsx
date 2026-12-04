import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { PeriodPreset } from '@qtech-ems/contracts';
import { GadgetIcon } from './icons';
import { PeriodSelect } from './PeriodSelect';

export type CsvCell = string | number | null | undefined;
export interface GadgetCsv {
  headers: string[];
  rows: CsvCell[][];
  /** File name without extension. */
  filename?: string;
}

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/** Mockup table cell text: numbers with thousands separators, one decimal below 100, "-" for missing. */
export function csvCellText(c: CsvCell): string {
  if (typeof c === 'number')
    return Number.isFinite(c)
      ? c.toLocaleString('en-US', {
          minimumFractionDigits: Math.abs(c) < 100 && c % 1 ? 1 : 0,
          maximumFractionDigits: Math.abs(c) < 100 && c % 1 ? 1 : 0,
        })
      : '-';
  return c == null ? '-' : String(c);
}

export interface MaximizeOverlayProps {
  title: string;
  badge?: string;
  subtitle: string;
  periods: readonly PeriodPreset[];
  period: PeriodPreset | null;
  onPeriodChange: (p: PeriodPreset) => void;
  /** The gadget body at full size (chart area, 56 % of the modal). */
  children: ReactNode;
  /** Tabular data for the table under the chart; null shows "No tabular data". */
  csv: GadgetCsv | null;
  onDownload: () => void;
  /** Full detail content (registry view). When given it replaces the chart and table. */
  detail?: ReactNode;
  onClose: () => void;
}

/**
 * The maximize dialog (mockup `.g-overlay`): modal, focus trapped, Esc and a click on the dim backdrop close it,
 * and focus returns to the control that opened it. Rendered into the shell root so shell styles apply.
 */
export function MaximizeOverlay({
  title,
  badge,
  subtitle,
  periods,
  period,
  onPeriodChange,
  children,
  csv,
  onDownload,
  detail,
  onClose,
}: MaximizeOverlayProps) {
  const root = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    document.body.classList.add('no-scroll');
    root.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab' || !root.current) return;
      const els = [...root.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (els.length === 0) {
        e.preventDefault();
        return;
      }
      const first = els[0]!;
      const last = els[els.length - 1]!;
      const active = document.activeElement;
      const inside = root.current.contains(active);
      if (e.shiftKey && (active === first || !inside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !inside)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.body.classList.remove('no-scroll');
      if (opener && document.contains(opener)) opener.focus();
    };
  }, []);

  const host = document.querySelector('.ems-v2') ?? document.body;
  return createPortal(
    <div
      ref={root}
      className="g-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`${title} (maximized)`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="g-modal">
        <div className="m-head">
          <div>
            <h2 className="g-title">{title}</h2>
            <div className="g-sub m-sub" hidden={!subtitle}>
              {subtitle}
            </div>
          </div>
          <div className="g-tools">
            {badge && <span className="g-badge">{badge}</span>}
            {periods.length > 0 && period && (
              <PeriodSelect periods={periods} value={period} onChange={onPeriodChange} />
            )}
            <button type="button" className="btn-ghost" onClick={onDownload} disabled={!csv}>
              Download CSV
            </button>
            <button
              type="button"
              className="g-ico"
              title="Close (Esc)"
              aria-label="Close"
              onClick={onClose}
            >
              <GadgetIcon name="close" />
            </button>
          </div>
        </div>
        {detail ? (
          <div className="m-detail">{detail}</div>
        ) : (
          <>
            <div className="m-chart g-body">{children}</div>
            <div className="m-table">
              {csv ? (
                <table className="m-tbl">
                  <thead>
                    <tr>
                      {csv.headers.map((h, i) => (
                        <th key={i} scope="col">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {csv.rows.map((r, i) => (
                      <tr key={i}>
                        {r.map((c, j) => (
                          <td key={j}>{csvCellText(c)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="m-nodata">No tabular data for this gadget.</div>
              )}
            </div>
          </>
        )}
      </div>
    </div>,
    host,
  );
}
