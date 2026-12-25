/** A tariff event in words: the old and new start and rates, and the months that got a new price. */
type Rates = {
  peakWindows: { startHour: number; endHour: number }[];
  peakRatePerKwh: number | null;
  offPeakRatePerKwh: number | null;
  mdiRatePerKw: number | null;
  fixedChargePerMonth: number | null;
};
type Side = { effectiveFrom?: string | null; tariff?: Rates } | undefined;

const num = new Intl.NumberFormat('en-PK', { maximumFractionDigits: 2 });
const day = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Asia/Karachi',
});
const month = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

const value = (n: number | null | undefined, unit: string) =>
  n === null || n === undefined ? 'not set' : `${num.format(n)} ${unit}`;
const hours = (t: Rates) =>
  t.peakWindows.length
    ? t.peakWindows.map((w) => `${w.startHour}:00 to ${w.endHour}:00`).join(', ')
    : 'none';
const startText = (iso: string | null) => {
  if (iso === null) return 'the beginning';
  const time = iso.slice(11, 16);
  return `${day.format(new Date(iso))}${time === '00:00' ? '' : `, ${time}`}`;
};

const LINES: [string, (t: Rates) => string][] = [
  ['Off-peak rate', (t) => value(t.offPeakRatePerKwh, 'PKR per kWh')],
  ['Peak rate', (t) => value(t.peakRatePerKwh, 'PKR per kWh')],
  ['Peak hours', hours],
  ['MDI charge', (t) => value(t.mdiRatePerKw, 'PKR per kW')],
  ['Fixed charge', (t) => value(t.fixedChargePerMonth, 'PKR per month')],
];

const isRates = (t: unknown): t is Rates =>
  !!t && typeof t === 'object' && Array.isArray((t as Rates).peakWindows);
/** Version events carry `{ effectiveFrom, tariff }`, the older single save the rates themselves. */
const side = (v: unknown): Side => {
  if (isRates(v)) return { tariff: v };
  const s = v as Side;
  return s && isRates(s.tariff) ? s : undefined;
};

/** Null for any other detail (shown as stored). */
export function tariffChanges(detail: unknown): string | null {
  const d = detail as {
    before?: unknown;
    after?: unknown;
    months?: { month: string; oldTotal: number | null; newTotal: number | null; soFar?: boolean }[];
    noCostAfter?: boolean;
  } | null;
  if (!d || typeof d !== 'object') return null;
  const was = side(d.before);
  const now = side(d.after);
  if (!was?.tariff && !now?.tariff) return null;
  const out: string[] = [];
  const from = (s: Side) =>
    s && s.effectiveFrom !== undefined ? startText(s.effectiveFrom) : undefined;
  const a = from(was);
  const b = from(now);
  if (a !== undefined && b !== undefined) out.push(`Applies from: ${a} -> ${b}`);
  else if (b !== undefined) out.push(`New rates, from ${b}`);
  else if (a !== undefined) out.push(`Deleted the rates that applied from ${a}`);
  // only what changed
  for (const [name, show] of LINES) {
    const x = was?.tariff ? show(was.tariff) : 'not set';
    const y = now?.tariff ? show(now.tariff) : 'not set';
    if (x !== y) out.push(`${name}: ${x} -> ${y}`);
  }
  if (d.months?.length) {
    out.push('Months that got a new price:');
    const money = (n: number | null) => (n === null ? 'no figure' : `PKR ${num.format(n)}`);
    for (const m of d.months)
      out.push(
        `${month.format(new Date(`${m.month}-01T00:00:00Z`))}${m.soFar ? ' (so far)' : ''}: ${money(m.oldTotal)} -> ${money(m.newTotal)}`,
      );
  }
  if (d.noCostAfter) out.push('After this there is no energy cost.');
  return out.join('\n');
}
