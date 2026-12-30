export const EM_DASH = '—';

export interface Formatted {
  text: string;
  unit: string;
}

function num(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

// One formatter per number of digits: making one costs far more than using it.
const numberFormats = new Map<number, Intl.NumberFormat>();

function numberFormat(digits: number): Intl.NumberFormat {
  let f = numberFormats.get(digits);
  if (!f) {
    f = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    numberFormats.set(digits, f);
  }
  return f;
}

/** Fixed decimals with thin grouping; null/NaN renders as an em dash, never 0. */
export function fmtNumber(v: number | null | undefined, digits = 1): string {
  if (!num(v)) return EM_DASH;
  // Never render negative zero: -0 and tiny negatives that round to zero print as plain 0.
  if (Math.abs(v) < 0.5 * 10 ** -digits) v = 0;
  return numberFormat(digits).format(v);
}

const unitFmt =
  (unit: string, digits: number) =>
  (v: number | null | undefined): Formatted => ({
    text: fmtNumber(v, digits),
    unit,
  });

export const fmtKw = unitFmt('kW', 1);
export const fmtKvar = unitFmt('kVAR', 1);
export const fmtKva = unitFmt('kVA', 1);
export const fmtVolts = unitFmt('V', 1);
export const fmtAmps = unitFmt('A', 1);
export const fmtHz = unitFmt('Hz', 2);

/** Energy in kWh; switches to MWh from 10 000 kWh so tiles stay compact. */
export function fmtKwh(v: number | null | undefined): Formatted {
  if (!num(v)) return { text: EM_DASH, unit: 'kWh' };
  if (Math.abs(v) >= 10_000) return { text: fmtNumber(v / 1000, 2), unit: 'MWh' };
  return { text: fmtNumber(v, v >= 100 ? 0 : 1), unit: 'kWh' };
}

/** Power factor with lead/lag. pf_total_lead is truthy when the load is leading. */
export function fmtPf(pf: number | null | undefined, lead?: number | boolean | null): Formatted {
  if (!num(pf)) return { text: EM_DASH, unit: '' };
  const dir = lead === null || lead === undefined ? '' : lead ? 'lead' : 'lag';
  return { text: Math.abs(pf).toFixed(2), unit: dir };
}

/** Signed change in percent with a real minus sign. A change that rounds to zero is "0.0%", never "+0.0%" or "−0.0%". */
export function fmtSignedPct(v: number | null | undefined, digits = 1): string {
  if (!num(v)) return EM_DASH;
  const body = fmtNumber(Math.abs(v), digits);
  if (Number(body.replace(/,/g, '')) === 0) return `${body}%`;
  return `${v > 0 ? '+' : '−'}${body}%`;
}

export function fmtPercent(v: number | null | undefined, digits = 0): string {
  return num(v) ? `${fmtNumber(v, digits)}%` : EM_DASH;
}

/** Wh / VARh counters -> kWh / kvarh style value in thousands. */
export function whToKwh(wh: number | null | undefined): number | null {
  return num(wh) ? wh / 1000 : null;
}
