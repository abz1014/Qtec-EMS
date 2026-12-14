import { KpiIdSchema, type KpiDenominator, type KpiPeriodGrain } from '@qtech-ems/contracts';

/** Pure parts of the KPI inputs page (B5.7a): ids, periods, values and the table order. */

export const GRAIN_LABEL: Record<KpiPeriodGrain, string> = {
  day: 'Day',
  month: 'Month',
  year: 'Year',
};

export const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export const YEAR_MIN = 2000;
export const YEAR_MAX = 2100;
export const VALUE_MAX = 1e12;

/** A small stable hash, so a name with no A-Z or digit (another script) still gets an ASCII id. */
function hash36(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** An id the API accepts (ASCII letters, digits, underscore, dot, hyphen; 1-64 characters) made from a name. */
export function slugKpiId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56)
    .replace(/-+$/g, '');
  return slug || `kpi-${hash36(name.trim().toLowerCase())}`;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The id for a typed name. A name that already exists keeps its id (so a new period joins that KPI); a new name
 * gets a free id made from it. The id is never shown to the user as something to type.
 */
export function idForName(name: string, existing: readonly Pick<KpiDenominator, 'id' | 'name'>[]) {
  const known = existing.find((e) => sameName(e.name, name));
  if (known) return known.id;
  const taken = new Set(existing.map((e) => e.id));
  const base = slugKpiId(name);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base.slice(0, 60)}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export interface PeriodInput {
  grain: KpiPeriodGrain;
  /** Day: `YYYY-MM-DD` (the date input). */
  day: string;
  /** Month: 1-12 as text. */
  month: string;
  year: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** The first moment of the period in site time (+05:00), or an error text for the field. */
export function periodStartOf(p: PeriodInput): { iso: string } | { error: string } {
  if (p.grain === 'day') {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(p.day);
    if (!m) return { error: 'Pick a date' };
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const probe = new Date(Date.UTC(y, mo - 1, d));
    if (probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d || y < YEAR_MIN || y > YEAR_MAX)
      return { error: 'Pick a real date' };
    return { iso: `${m[1]}-${m[2]}-${m[3]}T00:00:00+05:00` };
  }
  const y = Number(p.year);
  if (!/^\d{4}$/.test(p.year.trim()) || y < YEAR_MIN || y > YEAR_MAX)
    return { error: `Enter a year between ${YEAR_MIN} and ${YEAR_MAX}` };
  if (p.grain === 'year') return { iso: `${y}-01-01T00:00:00+05:00` };
  const mo = Number(p.month);
  if (!Number.isInteger(mo) || mo < 1 || mo > 12) return { error: 'Pick a month' };
  return { iso: `${y}-${pad(mo)}-01T00:00:00+05:00` };
}

/** Splits a stored period start (site ISO) back into the form parts. Reads the text, so no time zone is involved. */
export function periodInputOf(grain: KpiPeriodGrain, periodStart: string): PeriodInput {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(periodStart);
  return {
    grain,
    day: m ? `${m[1]}-${m[2]}-${m[3]}` : '',
    month: m ? String(Number(m[2])) : '',
    year: m ? m[1]! : '',
  };
}

/** "03 Nov 2026", "Nov 2026" or "2026". */
export function periodLabel(grain: KpiPeriodGrain, periodStart: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(periodStart);
  if (!m) return periodStart;
  const mon = MONTHS[Number(m[2]) - 1]?.slice(0, 3) ?? m[2];
  if (grain === 'year') return m[1]!;
  if (grain === 'month') return `${mon} ${m[1]}`;
  return `${m[3]} ${mon} ${m[1]}`;
}

/**
 * A positive number up to 1e12 from what the user typed, or an error text. Accepted: plain digits with one decimal
 * point (1200, 1200.5, 0.25), or thousands commas in the 1,234,567 pattern. Refused as unclear: "1.200" and "12.340" (a thousands point, or a
 * decimal?), commas in the wrong place, more than one point.
 */
export function parseValue(text: string): { value: number } | { error: string } {
  const t = text.trim();
  if (t === '') return { error: 'Enter a value' };
  const grouped = /^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(t);
  const plain = /^(\d+(\.\d+)?|\.\d+)$/.test(t);
  if (!grouped && !plain)
    return { error: 'Enter digits with one decimal point, such as 1200 or 1,200.5' };
  // 1.200, 12.340, 1.250: it reads as a thousands point in some countries. 12.345 cannot (no trailing zero).
  if (/^[1-9]\d{0,2}\.\d{2}0$/.test(t)) {
    const thousands = t.replace('.', '');
    const decimal = t.replace(/0+$/, '');
    return {
      error: `"${t}" is unclear: it could mean ${Number(thousands).toLocaleString('en-US')} or ${decimal}. Write ${thousands} or ${decimal} to be clear.`,
    };
  }
  const n = Number(t.replace(/,/g, ''));
  if (!Number.isFinite(n) || n <= 0) return { error: 'Enter a number greater than 0' };
  if (n > VALUE_MAX) return { error: 'That number is too large' };
  return { value: n };
}

/** A number as plain digits for a text field (no exponent, no grouping). */
export function plainNumber(n: number): string {
  return n.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 });
}

export function validName(name: string): string | null {
  const t = name.trim();
  if (!t) return 'Enter a name';
  if (t.length > 120) return 'Use 120 characters or fewer';
  return null;
}

export function validUnit(unit: string): string | null {
  const t = unit.trim();
  if (!t) return 'Enter a unit';
  if (t.length > 32) return 'Use 32 characters or fewer';
  return null;
}

/** Table order: by name, then newest period first. */
export function sortEntries(list: readonly KpiDenominator[]): KpiDenominator[] {
  return [...list].sort(
    (a, b) =>
      a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) ||
      a.id.localeCompare(b.id) ||
      b.periodStart.localeCompare(a.periodStart),
  );
}

const pkTime = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Asia/Karachi',
});

/** "03 Dec 2026, 14:05" in site time; an em dash when unknown. */
export function enteredAtLabel(iso: string | null): string {
  if (!iso) return '—';
  const t = Date.parse(iso);
  return Number.isFinite(t) ? pkTime.format(t) : '—';
}

const numBig = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
// under 1: count significant digits, so 0.0000004 does not show as 0
const numSmall = new Intl.NumberFormat('en-US', {
  maximumSignificantDigits: 6,
  maximumFractionDigits: 20,
});
export const valueLabel = (n: number) => (n < 1 ? numSmall : numBig).format(n);

/** The generated id always satisfies the contract's id rule (checked by the unit tests). */
export const isValidKpiId = (id: string) => KpiIdSchema.safeParse(id).success;
