import type { ReactNode } from 'react';
import type { GadgetDoc } from '@qtech-ems/contracts';
import type { CsvCell } from '../gadgets/csv';
import type { GadgetContext, GadgetResult } from '../gadgets/types';
import type { DetailPeriod } from './detailPeriod';

/** What every detail hook receives: the gadget, and a context whose period is the detail's own. */
export interface DetailCtx {
  gadget: GadgetDoc;
  /** Same shape the dashboard gadgets read, with `period` replaced by the detail period. */
  ctx: GadgetContext;
  period: DetailPeriod;
}

export interface SummaryItem {
  label: string;
  /** Already formatted; "—" when there is no value. */
  value: string;
  note?: string;
}

export interface TableCol {
  label: string;
  numeric?: boolean;
  /** Decimals for numeric cells. */
  digits?: number;
  /** A drawn cell (e.g. a sparkline) for the row index; the column is left out of the CSV. */
  render?: (row: number) => ReactNode;
  /** Makes the cell a link (a device page or a Diagrams node); null leaves it as text. */
  href?: (row: number) => string | null;
}

/** The plotted points: shown as a labelled, scrollable table and exported as CSV (missing = empty cell). */
export interface DetailTableSpec {
  caption: string;
  columns: TableCol[];
  rows: CsvCell[][];
  /** A sentence about the figures, written as the last row of the CSV. */
  csvNote?: string;
}

export interface DetailModel {
  unit: string | null;
  /** A short sentence for the chart's accessible name. */
  chartLabel: string;
  chart: ReactNode;
  summary: SummaryItem[];
  table: DetailTableSpec;
  /** Content between the chart and the table (breakdown tables, filters). */
  extra?: ReactNode;
  notes?: string[];
}

/** As a card's result, without the read time: a detail view shows none. */
export type DetailResult =
  Exclude<GadgetResult<DetailModel>, { state: 'ready' }> | { state: 'ready'; data: DetailModel };
export type DetailHook = (d: DetailCtx) => DetailResult;
