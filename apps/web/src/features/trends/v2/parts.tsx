import type { ReactNode } from 'react';
import { downloadCsv, toCsv, withCsvNote, type CsvCell } from '@/features/dashboards/gadgets/csv';
import { fmtNum } from './model';
import './trends.css';

export interface CsvData {
  filename: string;
  headers: string[];
  rows: CsvCell[][];
}

/** The held-readings sentence as the last row, when there is one. */
export const withNote = (d: CsvData, note: string | null): CsvData =>
  note ? { ...d, rows: withCsvNote(d.rows, d.headers.length, note) } : d;

export function saveCsv(d: CsvData): void {
  downloadCsv(`${d.filename}.csv`, toCsv({ header: d.headers, rows: d.rows }));
}

/** Value rounded for CSV (3 decimals), empty for a gap. */
export const csvNum = (v: number | null | undefined): number | '' =>
  v === null || v === undefined || !Number.isFinite(v) ? '' : Number(v.toFixed(3));

/** ECharts `dataZoom` event: true when the view shows less than the whole range (live mode pauses then). */
export function isZoomed(p: unknown): boolean {
  const e = p as { start?: number; end?: number; batch?: Array<{ start?: number; end?: number }> };
  const z = e.batch?.[0] ?? e;
  return (z.start ?? 0) > 0.01 || (z.end ?? 100) < 99.99;
}

export function LiveBadge({ live, paused = false }: { live: boolean; paused?: boolean }) {
  const on = live && !paused;
  return (
    <span
      role="status"
      className={'trends-live' + (on ? '' : ' off')}
      title={
        paused
          ? 'Live updates are paused while the chart is zoomed'
          : live
            ? 'Last point follows the live meter reading'
            : 'Historical period'
      }
    >
      <i />
      {paused ? 'Paused' : live ? 'Live' : 'Historical'}
    </span>
  );
}

/** Period select (left), extra control, then Live/Historical and Export CSV on the right. */
export function Toolbar({
  period,
  onPeriod,
  options,
  live,
  extra,
  onCsv,
  csvDisabled,
  paused = false,
  onResume,
}: {
  period: string;
  onPeriod: (id: string) => void;
  options: ReadonlyArray<readonly [string, string]>;
  live: boolean;
  extra?: ReactNode;
  onCsv: () => void;
  csvDisabled?: boolean;
  /** Live updates are paused because the chart is zoomed; `onResume` resets the zoom and goes live again. */
  paused?: boolean;
  onResume?: () => void;
}) {
  return (
    <div className="trends-bar">
      <select
        className="g-select"
        aria-label="Period"
        value={period}
        onChange={(e) => onPeriod(e.target.value)}
      >
        {options.map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
      {extra}
      <span className="trends-sp" />
      <LiveBadge live={live} paused={paused} />
      {paused && onResume && (
        <button type="button" className="trends-btn" onClick={onResume}>
          Resume live
        </button>
      )}
      <button type="button" className="trends-btn" disabled={csvDisabled} onClick={onCsv}>
        Export CSV
      </button>
    </div>
  );
}

export interface LegendItem {
  name: string;
  color: string;
  dashed?: boolean;
  val: number | null;
  unit?: string;
  dp: number;
}

/** Legend row with the latest value of each series. Names render as text, never as HTML. */
export function Legend({ items }: { items: LegendItem[] }) {
  return (
    <div className="trends-legend" role="group" aria-label="Series legend" tabIndex={0}>
      {items.map((it, i) => (
        <span className="trends-chip" key={`${i}-${it.name}`}>
          <i
            style={
              it.dashed
                ? { background: 'transparent', borderTop: `2px dashed ${it.color}` }
                : { background: it.color }
            }
          />
          <span>{it.name}</span>
          <b>{it.val === null ? '-' : fmtNum(it.val, it.dp) + (it.unit ? ` ${it.unit}` : '')}</b>
        </span>
      ))}
    </div>
  );
}
