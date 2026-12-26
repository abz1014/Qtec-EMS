/** CSV export for gadgets. Missing values are written as empty cells, never as 0. */

export type CsvCell = string | number | null | undefined;

export interface CsvTable {
  header: string[];
  rows: CsvCell[][];
}

/** Spreadsheet apps run text starting with these as formulas; prefix such strings with a quote. */
function guard(s: string): string {
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

function cell(c: CsvCell): string {
  if (c === null || c === undefined) return '';
  if (typeof c === 'number') return Number.isFinite(c) ? String(c) : '';
  const s = guard(c);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** A sentence about the figures as a last row, with empty cells up to the columns so strict readers take the file. */
export function withCsvNote(
  rows: CsvCell[][],
  columns: number,
  note: string | null | undefined,
): CsvCell[][] {
  return note ? [...rows, [note, ...Array<string>(Math.max(0, columns - 1)).fill('')]] : rows;
}

/** RFC 4180 CSV (CRLF line endings). */
export function toCsv(t: CsvTable): string {
  return [t.header, ...t.rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function csvFileName(title: string, now: Date = new Date()): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'gadget';
  return `${slug}-${now.toISOString().slice(0, 10)}.csv`;
}

/** Saves a CSV through a temporary link (UTF-8 BOM so Excel reads non-ASCII names correctly). */
export function downloadCsv(fileName: string, csv: string): void {
  const url = URL.createObjectURL(new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
