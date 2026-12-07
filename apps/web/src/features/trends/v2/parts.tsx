import type { ReactNode } from 'react';
import { downloadCsv, toCsv, type CsvCell } from '@/features/dashboards/gadgets/csv';
import { fmtNum } from './model';
import './trends.css';

export interface CsvData {
  filename: string;
  headers: string[];
  rows: CsvCell[][];
}

export function saveCsv(d: CsvData): void {
  downloadCsv(`${d.filename}.csv`, toCsv({ header: d.headers, rows: d.rows }));
}

/** Value rounded for CSV (3 decimals), empty for a gap. */
export const csvNum = (v: number | null | undefined): number | '' =>
  v === null || v === undefined || !Number.isFinite(v) ? '' : Number(v.toFixed(3));

export function LiveBadge({ live }: { live: boolean }) {
  return (
    <span
      className={'trends-live' + (live ? '' : ' off')}
      title={live ? 'Last point follows the live meter reading' : 'Historical period'}
    >
      <i />
      {live ? 'Live' : 'Historical'}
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
}: {
  period: string;
  onPeriod: (id: string) => void;
  options: ReadonlyArray<readonly [string, string]>;
  live: boolean;
  extra?: ReactNode;
  onCsv: () => void;
  csvDisabled?: boolean;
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
      <LiveBadge live={live} />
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
