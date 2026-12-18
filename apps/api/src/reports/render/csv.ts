import { csvCell } from '../../users/audit-csv';
import {
  YIELD_EVERY_ROWS,
  throwIfAborted,
  yieldToEventLoop,
  type RenderOptions,
  type ReportModel,
  type ReportRenderer,
} from '../report.model';

type Cell = string | number | null;

/** CSV is for analysis: up to 4 decimals, no display rounding, no trailing zeros, never "-0" (owner answer 14). */
export const csvNumber = (n: number): string => {
  const r = Math.round(n * 1e4) / 1e4;
  return String(r); // String(-0) is already "0"
};

/**
 * One cell. Text goes through the existing `csvCell` (a leading `'` before `= + - @`, tab or CR; quoting).
 * Numbers are written as they are, so a negative number is never prefixed. Missing data is an empty cell,
 * never 0.
 */
const cell = (c: Cell | undefined): string =>
  typeof c === 'number' ? (Number.isFinite(c) ? csvNumber(c) : '') : csvCell(c ?? null);

const line = (cells: readonly (Cell | undefined)[]): string => cells.map(cell).join(',') + '\r\n';

/** UTF-8 BOM, CRLF: the header, the table rows, then the total row (as the web export). */
export async function renderCsv(model: ReportModel, opts: RenderOptions = {}): Promise<Buffer> {
  const yieldToLoop = opts.yieldToLoop ?? yieldToEventLoop;
  const parts: string[] = ['﻿', line(model.table.headers)];
  let chunk = '';
  let n = 0;
  for (const row of model.table.rows) {
    chunk += line(row);
    if (++n % YIELD_EVERY_ROWS === 0) {
      parts.push(chunk);
      chunk = '';
      await yieldToLoop();
      throwIfAborted(opts.signal);
    }
  }
  parts.push(chunk);
  if (model.table.totalRow) parts.push(line(model.table.totalRow));
  return Buffer.from(parts.join(''), 'utf8');
}

export const csvRenderer: ReportRenderer = {
  format: 'csv',
  contentType: 'text/csv; charset=utf-8',
  extension: 'csv',
  render: renderCsv,
};
