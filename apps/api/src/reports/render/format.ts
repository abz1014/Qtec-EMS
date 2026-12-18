/** Time text shared by the PDF and XLSX renderers. */

/** "10 Dec 2026, 15:04" in Pakistan time from an ISO time (the input text if it is not a time). */
export function pktText(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Karachi',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const g = (t: string): string => p.find((x) => x.type === t)?.value ?? '';
  return `${g('day')} ${g('month')} ${g('year')}, ${g('hour')}:${g('minute')}`;
}

type Cell = string | number | null;

const numberFormats = new Map<number, Intl.NumberFormat>();

/** One formatter per number of decimals (building one per cell was the slowest part of the cell text). */
function numberFormat(dp: number): Intl.NumberFormat {
  let f = numberFormats.get(dp);
  if (!f) {
    f = new Intl.NumberFormat('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
    numberFormats.set(dp, f);
  }
  return f;
}

/**
 * Fixed decimals for a column whose header names a unit (owner answer 12, 2026-12-17): kW, kVA, kVAR, V, A and %
 * one decimal, Hz two, power factor three, PKR none. The unit is the first word inside the last brackets of the
 * header ("Peak demand (kW, sum of meter peaks)" is kW). Any other column (kWh, kvarh, tCO2e, text) returns null
 * and keeps the old rule (none for a whole number, three below 10, one above); the answer gives kWh as "0-1",
 * which does not pick one.
 */
const UNIT_DECIMALS: Record<string, number> = {
  kw: 1,
  kva: 1,
  kvar: 1,
  v: 1,
  a: 1,
  '%': 1,
  hz: 2,
  pkr: 0,
  rs: 0,
  usd: 0,
};

/** Decimals for a bare unit text ("Hz", "kW", ...), or null. */
export const unitDecimals = (unit: string): number | null =>
  UNIT_DECIMALS[unit.trim().toLowerCase()] ?? null;

export function headerDecimals(header: string | undefined): number | null {
  if (!header) return null;
  if (/^power factor$/i.test(header.trim())) return 3;
  const m = /\(([^()]*)\)\s*$/.exec(header);
  if (!m) return /%/.test(header) ? 1 : null; // "% of contract" like "(%)"
  return unitDecimals((m[1] ?? '').split(',')[0]!);
}

/** A rounded text that is only zeros never keeps its minus sign ("-0", "-0.0": owner answer 122). */
export const dropMinusZero = (t: string): string => (/^-0(\.0+)?$/.test(t) ? t.slice(1) : t);

/**
 * Decimals of one cell. A column "Value" followed by a column "Unit" (the commissioning report) mixes units, so the
 * decimals come from the row's own Unit cell; a row with no unit whose first cell (the point label, or its key when it has none) is a key starting
 * "pf" (`pf_total`, `pf`) or says "power factor" gets three. Any other column uses the header (`headerDecimals`).
 */
export function decimalsFor(
  headers: readonly string[],
  row: readonly Cell[],
  i: number,
): number | null {
  const byHeader = headerDecimals(headers[i]);
  if (byHeader !== null) return byHeader;
  if (headers[i] !== 'Value' || headers[i + 1] !== 'Unit') return null;
  const unit = row[i + 1];
  const byUnit = typeof unit === 'string' ? unitDecimals(unit) : null;
  if (byUnit !== null) return byUnit;
  const label = row[0];
  return typeof label === 'string' && /^pf(_|$)|power factor/i.test(label) ? 3 : null;
}

/** Text of a number with `dp` decimals (null: the old rule: none for whole numbers, three below 10, one above). */
export function cellTextDp(c: Cell | undefined, dp: number | null): string {
  if (c === null || c === undefined) return '-';
  if (typeof c === 'string') return c;
  if (!Number.isFinite(c)) return '-'; // never "NaN" or "Infinity" on a page
  const d = dp ?? (c % 1 ? (Math.abs(c) < 10 ? 3 : 1) : 0);
  return dropMinusZero(numberFormat(d).format(c));
}

/**
 * Same rules as the web table (`cellText`): thousands separators, 3 or 1 decimals for fractions, "-" for none.
 * A column with a known unit (`headerDecimals`) uses that many decimals for every cell; "-0" prints as "0".
 */
export const cellText = (c: Cell | undefined, header?: string): string =>
  cellTextDp(c, headerDecimals(header));
