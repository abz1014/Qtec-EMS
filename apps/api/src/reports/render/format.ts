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

/** Same rules as the web table (`cellText`): thousands separators, 3 or 1 decimals for fractions, "-" for none. */
export function cellText(c: Cell | undefined): string {
  if (c === null || c === undefined) return '-';
  if (typeof c === 'string') return c;
  if (!Number.isFinite(c)) return '-'; // never "NaN" or "Infinity" on a page
  const dp = c % 1 ? (Math.abs(c) < 10 ? 3 : 1) : 0;
  return numberFormat(dp).format(c);
}
