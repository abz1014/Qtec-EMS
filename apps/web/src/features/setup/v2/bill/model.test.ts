import { billingPeriodForDate, type BillingSettings } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import {
  billSourceText,
  billWords,
  changedBills,
  isLongBill,
  isShortBill,
  siteToday,
  parseBillingDay,
  parseKw,
} from './model';

const TZ = 'Asia/Karachi';
const set = (enteredDates: string[], billingDay: number | null = 5): BillingSettings => ({
  enteredDates,
  billingDay,
});

describe('bill words', () => {
  it('says a bill over a year end without the years', () => {
    const p = billingPeriodForDate(set([]), TZ, '2026-12-24');
    expect(billWords(p)).toBe('5 December to 4 January');
    expect(billSourceText(p)).toBe(
      '31 days. Start: expected from the billing day. End: expected from the billing day.',
    );
  });
  it("uses the owner's label while no bill date is set", () => {
    expect(billSourceText(billingPeriodForDate(set([], 1), TZ, '2026-12-24'))).toBe(
      '31 days. Calendar month, because no bill date is entered.',
    );
  });
});

describe('changedBills', () => {
  it('lists the two bills a date moves between, over a year end', () => {
    const changed = changedBills(set([]), set(['2027-01-07']), TZ, ['2027-01-07']);
    expect(changed!.map((p) => `${p.startDate} ${p.lastDate}`)).toEqual([
      '2026-12-05 2027-01-06',
      '2027-01-07 2027-02-04',
    ]);
  });
  it('is empty when nothing moves', () => {
    expect(changedBills(set([]), set(['2027-01-05']), TZ, ['2027-01-05'])).toEqual([]);
  });
  it('shows the long bill that two far apart dates make', () => {
    const changed = changedBills(set(['2026-10-05']), set(['2026-10-05', '2027-01-05']), TZ, [
      '2027-01-05',
    ]);
    expect(changed!.filter(isLongBill).map((p) => p.startDate)).toEqual(['2026-10-05']);
  });
  it('gives no list, and does not throw, when more bills change than a list takes', () => {
    const far = changedBills(set(['2026-12-05']), set(['2026-12-05', '2096-12-05']), TZ, [
      '2096-12-05',
    ]);
    expect(far).toBeNull();
  });
  it('warns below 20 days only between two typed dates', () => {
    const ends = { startSource: 'entered', endSource: 'entered' } as const;
    expect(isShortBill({ days: 19, ...ends })).toBe(true);
    expect(isShortBill({ days: 20, ...ends })).toBe(false);
    expect(isShortBill({ days: 4, startSource: 'calendarMonth', endSource: 'entered' })).toBe(
      false,
    );
  });
  it('takes today in site time', () => {
    expect(siteToday(TZ, Date.parse('2027-02-28T23:59:59+05:00'))).toBe('2027-02-28');
    expect(siteToday(TZ, Date.parse('2027-03-01T00:00:00+05:00'))).toBe('2027-03-01');
  });
  it('warns above 40 days, not at 40', () => {
    expect(isLongBill({ days: 40 })).toBe(false);
    expect(isLongBill({ days: 41 })).toBe(true);
  });
});

describe('inputs', () => {
  it('billing day: empty is not set, 1 to 31 only', () => {
    expect(parseBillingDay(' ')).toEqual({ value: null });
    expect(parseBillingDay('31')).toEqual({ value: 31 });
    for (const bad of ['0', '32', '5.5', 'x']) expect(parseBillingDay(bad).error).toBeDefined();
  });
  it('kW: above 0 and within the bound', () => {
    expect(parseKw('1100')).toEqual({ value: 1100 });
    for (const bad of ['', '0', '-1', 'x', '1e12']) expect(parseKw(bad).error).toBeDefined();
  });
});
