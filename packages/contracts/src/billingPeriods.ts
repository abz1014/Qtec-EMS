/**
 * The billing calendar (plan item F-4; owner answers N-3, A2 and 2026-12-18 part 2 answer 5): which bill does a
 * moment belong to, and from when to when does that bill run?
 *
 * - Only start dates are stored. A bill ends where the next one starts, so there are no gaps and no overlaps.
 * - Dates the engineer entered win. The billing day, or the 1st without one, fills the other months, marked
 *   "expected". With no date typed and no billing day (or day 1), a bill is the calendar month, labelled as the
 *   owner worded it (`BILL_NOT_SET_LABEL`).
 * - Bills start at 00:00 in the site time zone. They never read the production calendar (the 06:00 day start).
 *
 * How entered dates and filled months meet: each month has one default start (the billing day, or the 1st). An
 * entered date takes the place of the default nearest to it (the earlier one on a tie), so a reading a few days
 * early or late moves that boundary and does not add a short bill. Defaults apply before the default replaced by
 * the first entered date and after the one replaced by the last; between entered dates only entered dates count.
 *
 * Dates are `YYYY-MM-DD`; instants are UTC milliseconds. All functions are pure.
 */
import {
  addLabelDays,
  CALENDAR_DATE_RE,
  zonedParts,
  zonedToInstant,
} from "./productionCalendar";

/** Owner answer A2: the label of a bill while no bill dates are set. */
export const BILL_NOT_SET_LABEL =
  "calendar month (provisional, bill dates not set)";

/** The most bills `billingPeriodsBetween` returns; a longer range throws a RangeError. */
export const MAX_BILLING_PERIODS = 600;

/** Typed and requested dates must be in these years, so that a mistyped year is refused. */
export const MIN_BILLING_YEAR = 2000;
export const MAX_BILLING_YEAR = 2100;

export interface BillingSettings {
  /** Bill dates the engineer entered (meter-reading dates), in any order. */
  enteredDates: readonly string[];
  /** Day of the month (1-31) bills are expected to be read, or null if not set. */
  billingDay: number | null;
}

/** Where a bill's start or end date comes from. */
export type BillingDateSource = "entered" | "expected" | "calendarMonth";

export interface BillingPeriod {
  /** First day of the bill. */
  startDate: string;
  /** First day of the next bill (exclusive). */
  endDate: string;
  /** Last day in this bill. */
  lastDate: string;
  /** 00:00 site time on `startDate`, UTC ms (inclusive). */
  start: number;
  /** 00:00 site time on `endDate`, UTC ms (exclusive). */
  end: number;
  /** Calendar days in the bill. */
  days: number;
  startSource: BillingDateSource;
  endSource: BillingDateSource;
  /**
   * `entered`: both dates typed. `calendarMonth`: no date is typed at all and the billing day is not set or is 1.
   * Otherwise `expected`.
   */
  status: BillingDateSource;
  /** `BILL_NOT_SET_LABEL` when `status` is `calendarMonth`, else null. */
  label: string | null;
}

/**
 * THE ONE PLACE that says which bill the meter-reading day belongs to. Owner answer 4 of 2026-12-24
 * (provisional): the new bill, from midnight, so the reading date, entered or expected, is its first day. If it
 * belongs to the old bill instead, return `addLabelDays(readingDate, 1)`.
 */
export function billStartFromReadingDate(readingDate: string): string {
  return readingDate;
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
/** Months since year 0, so that month arithmetic is a plain addition. */
const monthIndex = (date: string) =>
  Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;

function assertDate(date: string): void {
  if (
    !CALENDAR_DATE_RE.test(date) ||
    Number.isNaN(dayNumber(date)) ||
    addLabelDays(date, 0) !== date
  ) {
    throw new RangeError(`not a date (YYYY-MM-DD): ${date}`);
  }
  const year = Number(date.slice(0, 4));
  if (year < MIN_BILLING_YEAR || year > MAX_BILLING_YEAR) {
    throw new RangeError(
      `the year must be ${MIN_BILLING_YEAR} to ${MAX_BILLING_YEAR}: ${date}`,
    );
  }
}

/**
 * The billing day in one month. Owner answer 5 of 2026-12-24 (provisional): day 29, 30 or 31 in a shorter month
 * is the last day of that month.
 */
function billingDayInMonth(month: number, billingDay: number): string {
  const y = Math.floor(month / 12);
  const m = (month % 12) + 1;
  const length = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${pad(y, 4)}-${pad(m)}-${pad(Math.min(billingDay, length))}`;
}

interface StartDate {
  date: string;
  source: BillingDateSource;
}

/** The start dates of a site's bills, as "the last one on or before" and "the first one after" a date. */
function billStarts({ enteredDates, billingDay }: BillingSettings) {
  if (
    billingDay !== null &&
    !(Number.isInteger(billingDay) && billingDay >= 1 && billingDay <= 31)
  ) {
    throw new RangeError(`billing day must be 1 to 31: ${billingDay}`);
  }
  enteredDates.forEach(assertDate);
  const entered = [
    ...new Set(enteredDates.map(billStartFromReadingDate)),
  ].sort();

  // billing day 1 with no dates is the calendar month too: nobody has set a bill date
  const calendarMonth =
    entered.length === 0 && (billingDay === null || billingDay === 1);
  const source: BillingDateSource = calendarMonth
    ? "calendarMonth"
    : "expected";
  const defaultIn = (month: number) =>
    calendarMonth
      ? billingDayInMonth(month, 1)
      : billStartFromReadingDate(billingDayInMonth(month, billingDay ?? 1));

  /** The month whose default an entered date replaces: the nearest one, the earlier on a tie. */
  const replacedMonth = (date: string) => {
    const at = monthIndex(date);
    const distance = (month: number) =>
      Math.abs(dayNumber(defaultIn(month)) - dayNumber(date));
    return [at - 1, at, at + 1].reduce((best, month) =>
      distance(month) < distance(best) ? month : best,
    );
  };
  const first = entered.length > 0 ? replacedMonth(entered[0]!) : null;
  const last = first === null ? null : replacedMonth(entered.at(-1)!);
  const suppressed = (month: number) =>
    first !== null && month >= first && month <= last!;

  return {
    onOrBefore(date: string): StartDate {
      let month = monthIndex(date);
      while (defaultIn(month) > date) month -= 1;
      if (suppressed(month)) month = first! - 1;
      const typed = entered.filter((d) => d <= date).at(-1);
      const filled = defaultIn(month);
      return typed !== undefined && typed >= filled
        ? { date: typed, source: "entered" }
        : { date: filled, source };
    },
    after(date: string): StartDate {
      let month = monthIndex(date);
      while (defaultIn(month) <= date) month += 1;
      if (suppressed(month)) month = last! + 1;
      const typed = entered.find((d) => d > date);
      const filled = defaultIn(month);
      return typed !== undefined && typed <= filled
        ? { date: typed, source: "entered" }
        : { date: filled, source };
    },
  };
}

const midnight = (date: string, tz: string) =>
  zonedToInstant(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)),
    Number(date.slice(8, 10)),
    0,
    tz,
  );

/** The bill a calendar date (site time) belongs to. */
export function billingPeriodForDate(
  settings: BillingSettings,
  tz: string,
  date: string,
): BillingPeriod {
  assertDate(date);
  return periodOf(billStarts(settings), tz, date);
}

/** No year check: the bill after one that ends in the last allowed year is still a bill. */
function periodOf(
  starts: ReturnType<typeof billStarts>,
  tz: string,
  date: string,
): BillingPeriod {
  const from = starts.onOrBefore(date);
  const to = starts.after(date);
  const status =
    from.source === to.source && from.source !== "expected"
      ? from.source
      : "expected";
  return {
    startDate: from.date,
    endDate: to.date,
    lastDate: addLabelDays(to.date, -1),
    start: midnight(from.date, tz),
    end: midnight(to.date, tz),
    days: dayNumber(to.date) - dayNumber(from.date),
    startSource: from.source,
    endSource: to.source,
    status,
    label: status === "calendarMonth" ? BILL_NOT_SET_LABEL : null,
  };
}

const siteDate = (ms: number, tz: string) => {
  const p = zonedParts(ms, tz);
  return `${pad(p.y, 4)}-${pad(p.m)}-${pad(p.d)}`;
};

/** The bill an instant belongs to. */
export function billingPeriodAt(
  settings: BillingSettings,
  tz: string,
  ms: number,
): BillingPeriod {
  return billingPeriodForDate(settings, tz, siteDate(ms, tz));
}

/** Every bill that overlaps [from, to), oldest first; empty when `to` is not after `from`. */
export function billingPeriodsBetween(
  settings: BillingSettings,
  tz: string,
  from: number,
  to: number,
): BillingPeriod[] {
  if (Number.isNaN(from) || Number.isNaN(to)) {
    throw new RangeError("billingPeriodsBetween: from and to must be instants");
  }
  const out: BillingPeriod[] = [];
  if (to <= from) return out;
  const starts = billStarts(settings);
  let period = billingPeriodAt(settings, tz, from);
  while (period.start < to) {
    if (out.length === MAX_BILLING_PERIODS) {
      throw new RangeError(
        `The range covers more than ${MAX_BILLING_PERIODS} bills. Choose a shorter range.`,
      );
    }
    out.push(period);
    period = periodOf(starts, tz, period.endDate);
  }
  return out;
}
