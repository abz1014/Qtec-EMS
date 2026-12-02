export const EM_DASH = '—';

export interface Formatted {
  text: string;
  unit: string;
}

function num(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** Fixed decimals with thin grouping; null/NaN renders as an em dash, never 0. */
export function fmtNumber(v: number | null | undefined, digits = 1): string {
  if (!num(v)) return EM_DASH;
  return v.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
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

export function fmtPercent(v: number | null | undefined, digits = 0): string {
  return num(v) ? `${fmtNumber(v, digits)}%` : EM_DASH;
}

/** Wh / VARh counters -> kWh / kVARh style value in thousands. */
export function whToKwh(wh: number | null | undefined): number | null {
  return num(wh) ? wh / 1000 : null;
}
