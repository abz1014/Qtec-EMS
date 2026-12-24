/**
 * The one number rule of report tables, shared by the screen, the PDF and the Excel file (owner answers 12 and 122
 * of 2026-12-17, E1 to E4 of 2026-12-18). Table cells carry unrounded values; only the text is rounded.
 *
 * - A column has one number of decimals in every row, total row included.
 * - kWh: 1 decimal in an hourly report, none in every other report.
 * - Power factor 3, Hz 2, currency 0.
 * - kW, kVA, kVAR, kvarh, V, A, % (one decimal) and tCO2e (three): when every number of the column is whole at that
 *   precision the column shows none ("120", not "120.0").
 */
export type ReportCell = string | number | null;

export interface ReportTableData {
  headers: readonly string[];
  rows: readonly (readonly ReportCell[])[];
  totalRow?: readonly ReportCell[];
}

/** Decimals of a unit, also used for one row of a mixed column (the commissioning report's "Value"). */
const UNIT_DECIMALS: Record<string, number> = {
  kw: 1,
  kva: 1,
  kvar: 1,
  v: 1,
  a: 1,
  "%": 1,
  hz: 2,
  pkr: 0,
  rs: 0,
  usd: 0,
};

/** Units that only name a column: the precision the report models used before (kvarh 1, tCO2e 3). */
const COLUMN_DECIMALS: Record<string, number> = { kvarh: 1, tco2e: 3 };

/** Columns of these units show no decimals when all their numbers are whole. */
const TRIM_WHOLE = new Set(["kw", "kva", "kvar", "kvarh", "v", "a", "%", "tco2e"]);

/** Decimals for a bare unit text ("Hz", "kW", ...), or null. */
export const unitDecimals = (unit: string): number | null =>
  UNIT_DECIMALS[unit.trim().toLowerCase()] ?? null;

/** The unit a header names: the first word inside its last brackets ("Peak demand (kW, ...)" is "kw"). */
function headerUnit(header: string): string | null {
  const m = /\(([^()]*)\)\s*$/.exec(header);
  if (m) return (m[1] ?? "").split(",")[0]!.trim().toLowerCase();
  return /%/.test(header) ? "%" : null; // "% of contract"
}

/** kWh decimals of a report, from its rollup text ("Hourly", "Daily", ...). */
export const kwhDecimals = (rollupText: string): number => (rollupText === "Hourly" ? 1 : 0);

/** The rule for a number with no unit: none for a whole number, three below 10, one above. */
export const plainDecimals = (v: number): number => (v % 1 ? (Math.abs(v) < 10 ? 3 : 1) : 0);

const formats = new Map<number, Intl.NumberFormat>();

/** A rounded number with thousands separators; a value that rounds to zero never keeps a minus sign. */
export function reportNumberText(v: number, dp: number): string {
  let f = formats.get(dp);
  if (!f) {
    f = new Intl.NumberFormat("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
    formats.set(dp, f);
  }
  const t = f.format(v);
  return /^-0(\.0+)?$/.test(t) ? t.slice(1) : t;
}

/** Text of one table cell: "-" for no value (never "NaN" or "Infinity"), text as it is. */
export function reportCellText(c: ReportCell | undefined, dp: number | null = null): string {
  if (c === null || c === undefined) return "-";
  if (typeof c === "string") return c;
  if (!Number.isFinite(c)) return "-";
  return reportNumberText(c, dp ?? plainDecimals(c));
}

/** Share text: one decimal; "<0.1" for a tiny positive share, ">99.9" for a part that is not the whole. */
export function reportShareText(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return "-";
  if (pct > 0 && pct < 0.05) return "<0.1";
  if (pct < 100 && pct >= 99.95) return ">99.9";
  return reportNumberText(pct, 1);
}

/** A number as written to a CSV file: up to 4 decimals, no trailing zeros, never "-0". */
export const csvNumber = (n: number): string => String(Math.round(n * 1e4) / 1e4);

function columnDecimals(t: ReportTableData, i: number, rollupText: string): number | null {
  const header = (t.headers[i] ?? "").trim();
  if (/^power factor$/i.test(header)) return 3;
  const unit = headerUnit(header);
  if (unit === "kwh") return kwhDecimals(rollupText);
  const numbers: number[] = [];
  for (const row of t.totalRow ? [...t.rows, t.totalRow] : t.rows) {
    const c = row[i];
    if (typeof c === "number" && Number.isFinite(c)) numbers.push(c);
  }
  const dp = unit === null ? null : (UNIT_DECIMALS[unit] ?? COLUMN_DECIMALS[unit] ?? null);
  if (dp === null) return numbers.reduce((m, v) => Math.max(m, plainDecimals(v)), 0);
  const scale = 10 ** dp;
  const whole = TRIM_WHOLE.has(unit!) && numbers.every((v) => Math.round(Math.abs(v) * scale) % scale === 0);
  return whole ? 0 : dp;
}

/**
 * The decimals of every cell of a table: `(row, column) => decimals`, null for the rule of a single number
 * (`plainDecimals`). A column "Value" followed by a column "Unit" (the commissioning report) mixes units, so there the
 * row's own Unit decides; a row with no unit whose first cell is a key starting "pf" or says "power factor" gets three.
 */
export function reportTableDecimals(
  t: ReportTableData,
  rollupText: string,
): (row: readonly ReportCell[], i: number) => number | null {
  const mixed = (i: number): boolean => t.headers[i] === "Value" && t.headers[i + 1] === "Unit";
  const columns = t.headers.map((_, i) => (mixed(i) ? null : columnDecimals(t, i, rollupText)));
  return (row, i) => {
    if (!mixed(i)) return columns[i] ?? null;
    const unit = row[i + 1];
    const byUnit = typeof unit === "string" ? unitDecimals(unit) : null;
    if (byUnit !== null) return byUnit;
    const label = row[0];
    return typeof label === "string" && /^pf(_|$)|power factor/i.test(label) ? 3 : null;
  };
}
