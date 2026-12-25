import {
  addLabelDays,
  billingPeriodsBetween,
  calendarDateProblem,
  CONNECTION_NAME_MAX,
  LONG_BILL_DAYS,
  SHORT_BILL_DAYS,
  MDI_MAX_KW,
  zonedParts,
  type BillingPeriod,
  type BillingSettings,
  type DemandCombination,
} from '@qtech-ems/contracts';

const format = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' });
const full = format({ day: 'numeric', month: 'long', year: 'numeric' });
const short = format({ day: 'numeric', month: 'long' });
const asDate = (label: string) => new Date(`${label}T00:00:00Z`);

/** "5 December 2026" */
export const longDate = (label: string) => full.format(asDate(label));
/** "5 December to 4 January": the headline of the running bill. */
export const billWords = (p: Pick<BillingPeriod, 'startDate' | 'lastDate'>) =>
  `${short.format(asDate(p.startDate))} to ${short.format(asDate(p.lastDate))}`;
/** With years, for lists where a bill may be far from today. */
export const billWordsFull = (p: Pick<BillingPeriod, 'startDate' | 'lastDate'>) =>
  `${longDate(p.startDate)} to ${longDate(p.lastDate)}`;

export { LONG_BILL_DAYS, SHORT_BILL_DAYS };
/** A bill shorter than this gets a warning, never a block (owner answer of 2026-12-25). */
export const isShortBill = (p: Pick<BillingPeriod, 'days' | 'startSource' | 'endSource'>) =>
  p.days < SHORT_BILL_DAYS && p.startSource === 'entered' && p.endSource === 'entered';
/** Longer than about 40 days (owner answer 6 of 2026-12-24); the server warns of saved ones itself. */
export const isLongBill = (p: Pick<BillingPeriod, 'days'>) => p.days > LONG_BILL_DAYS;

const SOURCE = {
  entered: 'entered',
  expected: 'expected from the billing day',
  calendarMonth: 'the calendar month',
} as const;

/** Where the running bill's two ends come from. */
export function billSourceText(p: BillingPeriod): string {
  const days = `${p.days} days.`;
  if (p.label) return `${days} Calendar month, because no bill date is entered.`;
  return `${days} Start: ${SOURCE[p.startSource]}. End: ${SOURCE[p.endSource]}.`;
}

/** Today's date in site time, `YYYY-MM-DD`. */
export function siteToday(timeZone: string, now = Date.now()): string {
  const p = zonedParts(now, timeZone);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

/**
 * The bills that would be different after a change: those of `after` (around the touched dates) that `before` does
 * not have. A change only moves bills between the entered dates next to it, so the search stops there.
 */
export function changedBills(
  before: BillingSettings,
  after: BillingSettings,
  timeZone: string,
  touched: readonly string[],
): BillingPeriod[] | null {
  if (touched.length === 0) return [];
  const all = [...new Set([...before.enteredDates, ...after.enteredDates])].sort();
  const sorted = [...touched].sort();
  const from = all.filter((d) => d < sorted[0]!).at(-1) ?? sorted[0]!;
  const to = all.find((d) => d > sorted.at(-1)!) ?? sorted.at(-1)!;
  const at = (date: string, days: number) => Date.parse(`${addLabelDays(date, days)}T12:00:00Z`);
  const bills = (s: BillingSettings) =>
    billingPeriodsBetween(s, timeZone, at(from, -70), at(to, 70));
  try {
    const old = new Set(bills(before).map((p) => `${p.startDate} ${p.endDate}`));
    return bills(after).filter((p) => !old.has(`${p.startDate} ${p.endDate}`));
  } catch (e) {
    // a date far away (a mistyped year) spans more bills than the list takes
    if (e instanceof RangeError) return null;
    throw e;
  }
}

export function nameProblem(text: string): string | undefined {
  if (!text.trim()) return 'Enter a name';
  if (/\p{Cc}/u.test(text.trim())) return 'Remove tabs and line breaks';
  if (text.trim().length > CONNECTION_NAME_MAX)
    return `Use at most ${CONNECTION_NAME_MAX} characters`;
  return undefined;
}

/** Blank means not set. */
export function parseBillingDay(text: string): { value: number | null; error?: string } {
  const t = text.trim();
  if (t === '') return { value: null };
  const n = Number(t);
  if (!Number.isInteger(n) || n < 1 || n > 31)
    return { value: null, error: 'Enter a day from 1 to 31, or leave it empty' };
  return { value: n };
}

export function parseKw(text: string): { value: number | null; error?: string } {
  const n = Number(text.trim());
  if (text.trim() === '' || !Number.isFinite(n) || n <= 0)
    return { value: null, error: 'Enter a number of kW above 0' };
  if (n > MDI_MAX_KW) return { value: null, error: `Must be at most ${MDI_MAX_KW}` };
  return { value: n };
}

export const dateProblem = (text: string): string | undefined =>
  calendarDateProblem(text) ? 'Pick a real date between 2000 and 2100' : undefined;

export const kwText = (kw: number) =>
  `${new Intl.NumberFormat('en-PK', { maximumFractionDigits: 3 }).format(kw)} kW`;

/** How the demand of several main meters of one bill is added (owner answer N-2). */
export const DEMAND_CHOICES: { value: DemandCombination; label: string }[] = [
  { value: 'coincident', label: 'Highest total of all main meters at the same moment (default)' },
  { value: 'separatePeaks', label: "Each meter's own highest demand, added together" },
];

export const BILLING_DAY_HINT =
  'The day the meter is usually read. 29, 30 or 31 means the last day of a shorter month. Empty = not set.';

/** SQL Server has no utility connections: the server answers 409 to every billing route. */
export const NOT_ON_SQL_SERVER = 'This page is not available on this installation (SQL Server).';
