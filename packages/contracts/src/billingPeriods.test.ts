import { describe, expect, it } from "vitest";
import {
  BILL_NOT_SET_LABEL,
  billingPeriodAt,
  billingPeriodForDate,
  billingPeriodsBetween,
  billStartFromReadingDate,
  type BillingSettings,
} from "./billingPeriods";

const TZ = "Asia/Karachi";
const HOUR = 3_600_000;
const set = (
  billingDay: number | null,
  ...enteredDates: string[]
): BillingSettings => ({ billingDay, enteredDates });
const utc = (iso: string) => Date.parse(iso);
/** `start..lastDate`, days and status of the bill a date falls in. */
const bill = (s: BillingSettings, date: string, tz = TZ) => {
  const p = billingPeriodForDate(s, tz, date);
  return [`${p.startDate}..${p.lastDate}`, p.days, p.status];
};

describe("calendar month (nothing entered)", () => {
  it("is the calendar month with the owner's label", () => {
    const p = billingPeriodForDate(set(null), TZ, "2026-12-17");
    expect(p).toMatchObject({
      startDate: "2026-12-01",
      endDate: "2027-01-01",
      lastDate: "2026-12-31",
      days: 31,
      status: "calendarMonth",
      startSource: "calendarMonth",
      endSource: "calendarMonth",
      label: BILL_NOT_SET_LABEL,
    });
    expect(BILL_NOT_SET_LABEL).toBe(
      "calendar month (provisional, bill dates not set)",
    );
    // 00:00 in Karachi is 19:00 UTC the day before
    expect(p.start).toBe(utc("2026-11-30T19:00:00Z"));
    expect(p.end).toBe(utc("2026-12-31T19:00:00Z"));
  });

  it("billing day 1 with no dates is the same", () => {
    expect(billingPeriodForDate(set(1), TZ, "2026-12-17")).toEqual(
      billingPeriodForDate(set(null), TZ, "2026-12-17"),
    );
  });

  it("February has 28 days, 29 in a leap year", () => {
    expect(bill(set(null), "2027-02-10")).toEqual([
      "2027-02-01..2027-02-28",
      28,
      "calendarMonth",
    ]);
    expect(bill(set(null), "2028-02-10")).toEqual([
      "2028-02-01..2028-02-29",
      29,
      "calendarMonth",
    ]);
  });
});

describe("billing day", () => {
  it("5 Dec 2026 to 4 Jan 2027 is 31 days, marked expected", () => {
    const p = billingPeriodForDate(set(5), TZ, "2027-01-04");
    expect(p).toMatchObject({
      startDate: "2026-12-05",
      lastDate: "2027-01-04",
      days: 31,
      status: "expected",
      label: null,
    });
    expect((p.end - p.start) / (24 * HOUR)).toBe(31);
    expect(bill(set(5), "2027-01-05")[0]).toBe("2027-01-05..2027-02-04");
  });

  it("starts at 00:00, not at 06:00", () => {
    const boundary = utc("2027-01-05T00:00:00+05:00");
    expect(billingPeriodAt(set(5), TZ, boundary - 1).startDate).toBe(
      "2026-12-05",
    );
    expect(billingPeriodAt(set(5), TZ, boundary).startDate).toBe("2027-01-05");
    expect(billingPeriodAt(set(5), TZ, boundary).start).toBe(boundary);
  });

  it.each([29, 30, 31])("day %i uses the last day of a short month", (day) => {
    expect(bill(set(day), "2027-02-28")[0]).toMatch(/^2027-02-28\.\./);
    expect(bill(set(day), "2028-02-29")[0]).toMatch(/^2028-02-29\.\./);
  });

  it("day 31 goes back to the 31st after a short month", () => {
    expect(bill(set(31), "2027-03-01")[0]).toBe("2027-02-28..2027-03-30");
    expect(bill(set(31), "2027-04-30")[0]).toBe("2027-04-30..2027-05-30");
  });

  it("rejects a billing day outside 1 to 31", () => {
    for (const day of [0, 32, 1.5]) {
      expect(() => bill(set(day), "2027-01-01")).toThrow(RangeError);
    }
  });
});

describe("entered dates", () => {
  it("a late reading replaces the expected date", () => {
    const s = set(5, "2026-12-05", "2027-01-08");
    expect(bill(s, "2027-01-07")).toEqual([
      "2026-12-05..2027-01-07",
      34,
      "entered",
    ]);
    expect(bill(s, "2027-01-08")).toEqual([
      "2027-01-08..2027-02-04",
      28,
      "expected",
    ]);
    expect(billingPeriodForDate(s, TZ, "2027-01-08")).toMatchObject({
      startSource: "entered",
      endSource: "expected",
    });
  });

  it("an early reading replaces the expected date, with no short bill", () => {
    const s = set(5, "2027-01-02");
    expect(bill(s, "2027-01-01")).toEqual([
      "2026-12-05..2027-01-01",
      28,
      "expected",
    ]);
    expect(bill(s, "2027-01-02")).toEqual([
      "2027-01-02..2027-02-04",
      34,
      "expected",
    ]);
    expect(bill(s, "2027-02-05")[0]).toBe("2027-02-05..2027-03-04");
  });

  it("the order they were entered in does not matter; duplicates count once", () => {
    const inOrder = set(5, "2026-12-07", "2027-01-04");
    const shuffled = set(5, "2027-01-04", "2026-12-07", "2027-01-04");
    for (const date of ["2026-12-06", "2026-12-20", "2027-01-04"]) {
      expect(billingPeriodForDate(shuffled, TZ, date)).toEqual(
        billingPeriodForDate(inOrder, TZ, date),
      );
    }
    expect(bill(shuffled, "2026-12-20")).toEqual([
      "2026-12-07..2027-01-03",
      28,
      "entered",
    ]);
  });

  it("allows a very long and a very short bill", () => {
    const s = set(5, "2027-01-05", "2027-06-05", "2027-06-07");
    expect(bill(s, "2027-03-05")).toEqual([
      "2027-01-05..2027-06-04",
      151,
      "entered",
    ]);
    expect(bill(s, "2027-06-06")).toEqual([
      "2027-06-05..2027-06-06",
      2,
      "entered",
    ]);
    expect(bill(s, "2027-06-07")[0]).toBe("2027-06-07..2027-07-04");
  });

  it("without a billing day the other months are calendar months", () => {
    const s = set(null, "2026-12-05");
    expect(bill(s, "2026-12-04")).toEqual([
      "2026-11-01..2026-12-04",
      34,
      "expected",
    ]);
    expect(bill(s, "2026-12-05")).toEqual([
      "2026-12-05..2026-12-31",
      27,
      "expected",
    ]);
    // a date is typed, so no bill may say "bill dates not set"
    for (const date of ["2027-01-10", "2026-10-10"]) {
      expect(billingPeriodForDate(s, TZ, date)).toMatchObject({
        status: "expected",
        startSource: "expected",
        label: null,
      });
    }
  });

  it("with no billing day, a late typed date lengthens the bill before it", () => {
    const s = set(null, "2026-12-20");
    expect(bill(s, "2026-12-19")[0]).toBe("2026-12-01..2026-12-19");
    expect(bill(s, "2026-12-20")[0]).toBe("2026-12-20..2027-01-31");
  });

  it("billing day 31 with a date typed just after a month end", () => {
    const s = set(31, "2027-01-02");
    expect(bill(s, "2027-01-01")[0]).toBe("2026-11-30..2027-01-01");
    expect(bill(s, "2027-01-02")[0]).toBe("2027-01-02..2027-01-30");
  });

  it("billing day 1 with typed dates is not the calendar month", () => {
    const s = set(1, "2026-12-01", "2027-01-01");
    expect(billingPeriodForDate(s, TZ, "2026-12-15")).toMatchObject({
      status: "entered",
      label: null,
    });
    expect(billingPeriodForDate(s, TZ, "2027-03-15")).toMatchObject({
      status: "expected",
      label: null,
    });
  });

  it("a date half way between two expected dates replaces the earlier one", () => {
    // billing day 1: 16 November is 15 days after 1 November and 15 before 1 December
    const s = set(1, "2026-11-16");
    expect(bill(s, "2026-11-15")[0]).toBe("2026-10-01..2026-11-15");
    expect(bill(s, "2026-11-16")[0]).toBe("2026-11-16..2026-11-30");
  });

  it("uses the entered date as the first day of the new bill", () => {
    expect(billStartFromReadingDate("2027-01-05")).toBe("2027-01-05");
    expect(bill(set(5, "2027-01-06"), "2027-01-06")[0]).toMatch(
      /^2027-01-06\.\./,
    );
  });

  it("refuses a year outside 2000 to 2100", () => {
    for (const date of ["1999-12-31", "2101-01-01", "0227-01-05"]) {
      expect(() => bill(set(5, date), "2027-01-01")).toThrow(RangeError);
      expect(() => bill(set(5), date)).toThrow(RangeError);
    }
    expect(bill(set(5), "2000-01-01")[0]).toBe("1999-12-05..2000-01-04");
    expect(
      billingPeriodsBetween(
        set(5),
        TZ,
        utc("2100-12-10T00:00:00Z"),
        utc("2100-12-20T00:00:00Z"),
      ),
    ).toHaveLength(1);
  });

  it("rejects something that is not a date", () => {
    for (const date of ["2027-02-30", "2027-13-01", "5 Jan 2027"]) {
      expect(() => bill(set(5, date), "2027-01-01")).toThrow(RangeError);
      expect(() => bill(set(5), date)).toThrow(RangeError);
    }
  });
});

describe("periods between two instants", () => {
  const list = (s: BillingSettings, from: string, to: string) =>
    billingPeriodsBetween(s, TZ, utc(from), utc(to));

  it("joins up with no gap or overlap across a year end", () => {
    const s = set(31, "2026-12-02", "2026-12-28", "2027-03-15", "2027-03-16");
    const all = list(s, "2026-06-01T00:00:00Z", "2028-06-01T00:00:00Z");
    for (let i = 1; i < all.length; i++) {
      expect(all[i]!.start).toBe(all[i - 1]!.end);
      expect(all[i]!.startDate).toBe(all[i - 1]!.endDate);
    }
    // every day lands in the same bill as the list says
    for (const p of all) {
      expect(billingPeriodForDate(s, TZ, p.startDate)).toEqual(p);
      expect(billingPeriodForDate(s, TZ, p.lastDate)).toEqual(p);
    }
  });

  it("includes only the bills that overlap the range", () => {
    expect(
      list(
        set(null),
        "2026-12-15T00:00:00+05:00",
        "2027-02-01T00:00:00+05:00",
      ).map((p) => p.startDate),
    ).toEqual(["2026-12-01", "2027-01-01"]);
    expect(
      list(set(null), "2027-01-01T00:00:00Z", "2027-01-01T00:00:00Z"),
    ).toEqual([]);
  });

  it("returns up to 600 bills and refuses more", () => {
    // 50 years of calendar months
    const from = "2000-01-01T00:00:00+05:00";
    expect(list(set(null), from, "2050-01-01T00:00:00+05:00")).toHaveLength(600);
    expect(() =>
      list(set(null), from, "2050-01-01T00:00:00.001+05:00"),
    ).toThrow(
      "The range covers more than 600 bills. Choose a shorter range.",
    );
  });

  it("refuses an end or start that is not an instant", () => {
    const at = utc("2027-01-01T00:00:00Z");
    expect(() => billingPeriodsBetween(set(null), TZ, at, NaN)).toThrow(
      RangeError,
    );
    expect(() => billingPeriodsBetween(set(null), TZ, NaN, at)).toThrow(
      RangeError,
    );
  });
});

describe("another time zone with clock changes", () => {
  const LONDON = "Europe/London";
  const oneDay = (date: string) =>
    billingPeriodForDate(set(null, date, nextDay(date)), LONDON, date);
  const nextDay = (date: string) =>
    new Date(Date.parse(`${date}T00:00:00Z`) + 24 * HOUR)
      .toISOString()
      .slice(0, 10);

  it("handles days of 23 and 25 hours", () => {
    const spring = oneDay("2027-03-28");
    const autumn = oneDay("2027-10-31");
    expect([spring.days, (spring.end - spring.start) / HOUR]).toEqual([1, 23]);
    expect([autumn.days, (autumn.end - autumn.start) / HOUR]).toEqual([1, 25]);
  });

  it("a bill does not start early when the clock jumps at midnight", () => {
    // Cairo, 24 April 2026: 00:00 does not exist, the clock goes to 01:00
    const s = set(24);
    const start = utc("2026-04-24T01:00:00+03:00");
    const p = billingPeriodForDate(s, "Africa/Cairo", "2026-04-24");
    expect(p.start).toBe(start);
    expect(billingPeriodAt(s, "Africa/Cairo", start - 1).end).toBe(start);
  });

  it("starts at the first midnight when midnight happens twice", () => {
    for (const [zone, date, first] of [
      ["Asia/Amman", "2021-10-29", "2021-10-29T00:00:00+03:00"],
      ["America/Havana", "2026-11-01", "2026-11-01T00:00:00-04:00"],
    ] as const) {
      const s = set(Number(date.slice(8)));
      expect(billingPeriodForDate(s, zone, date).start).toBe(utc(first));
      expect(billingPeriodAt(s, zone, utc(first)).startDate).toBe(date);
    }
  });

  it("starts each bill at local midnight either side of a change", () => {
    const march = billingPeriodForDate(set(null), LONDON, "2027-03-10");
    expect(march.start).toBe(utc("2027-03-01T00:00:00Z"));
    expect(march.end).toBe(utc("2027-04-01T00:00:00+01:00"));
    expect(march.days).toBe(31);
    expect(billingPeriodAt(set(null), LONDON, march.end - 1).startDate).toBe(
      "2027-03-01",
    );
    expect(billingPeriodAt(set(null), LONDON, march.end).startDate).toBe(
      "2027-04-01",
    );
  });
});
