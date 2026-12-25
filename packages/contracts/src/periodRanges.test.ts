/** Time ranges on the production day (F-1d, owner answers C1, C3, C5, C6). */
import { describe, expect, it } from "vitest";
import {
  costPeriodCut,
  periodBucketStarts,
  resolvePeriod,
  siteMidnight,
  startOfSiteWeek,
  weekStartLabel,
  windowOnProductionDay,
  type PeriodCut,
  type PeriodPreset,
} from "./periods";
import {
  calendarRuleProblems,
  DEFAULT_CALENDAR_RULE,
  productionDayAt,
  weekStartDayOf,
  type CalendarRule,
} from "./productionCalendar";
import { sumToBucket } from "./productionDayBuckets";

const H = 3_600_000;
const D = 24 * H;
const cut: PeriodCut = {
  rules: [DEFAULT_CALENDAR_RULE],
  timeZone: "Asia/Karachi",
};
/** Site wall clock. `m` is 1-based. */
const at = (y: number, m: number, d: number, h = 0, min = 0) =>
  siteMidnight(y, m - 1, d) + h * H + min * 60_000;
const oneShift = (effectiveFrom: string | null, start: string): CalendarRule => ({
  effectiveFrom,
  dayStart: start,
  shifts: [{ name: "A", start, lengthMinutes: 1440 }],
});

describe("week start (C1)", () => {
  // 2026-12-14 is a Monday
  const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  for (let day = 1; day <= 7; day++) {
    it(`starts the week on ${names[day - 1]} at 06:00`, () => {
      const first = 13 + day;
      const c = { ...cut, weekStartDay: day };
      // the first hour of the week, and the last minute before it
      const opens = resolvePeriod("this_week", at(2026, 12, first, 6), "previous", c);
      expect(opens.current.from).toBe(at(2026, 12, first, 6));
      expect(opens.current.to).toBe(at(2026, 12, first + 7, 6));
      expect(opens.previous!.from).toBe(at(2026, 12, first - 7, 6));
      expect(opens.buckets).toHaveLength(7);
      const before = resolvePeriod("this_week", at(2026, 12, first, 5, 59), "none", c);
      expect(before.current.to).toBe(at(2026, 12, first, 6));
      expect(weekStartLabel(`2026-12-${first}`, day)).toBe(`2026-12-${first}`);
      expect(startOfSiteWeek(at(2026, 12, first, 12), day)).toBe(at(2026, 12, first));
      expect(resolvePeriod("week_over_week", at(2026, 12, first, 12), "none", c).current.from).toBe(
        opens.current.from,
      );
    });
  }

  it("is Monday when not set or not 1 to 7", () => {
    expect(resolvePeriod("this_week", at(2026, 12, 17, 12), "none", cut).current.from).toBe(
      at(2026, 12, 14, 6),
    );
    for (const bad of [null, {}, { v: 0 }, { v: 8 }, { v: "2" }]) expect(weekStartDayOf(bad)).toBe(1);
    expect(weekStartDayOf({ v: 7 })).toBe(7);
  });

  it("changes nothing without a calendar (reports)", () => {
    expect(resolvePeriod("this_week", at(2026, 12, 17, 12)).current.from).toBe(at(2026, 12, 14));
  });
});

describe("Last 24 h is rolling, to the minute (C3)", () => {
  it("runs from now minus 24 h to now", () => {
    const now = at(2026, 12, 17, 14, 23) + 30_000;
    const r = resolvePeriod("last_24h", now, "previous", cut);
    expect(r.current).toMatchObject({ from: at(2026, 12, 16, 14, 24), to: at(2026, 12, 17, 14, 24) });
    expect(r.previous).toMatchObject({ from: at(2026, 12, 15, 14, 24), to: r.current.from });
    // the hour bars are the whole hours of the window, as before
    expect(r.buckets).toHaveLength(24);
    expect(r.buckets[0]).toBe(at(2026, 12, 16, 15));
    expect(r.inProgressIndex).toBe(23);
    const prev = periodBucketStarts(r, r.previous!);
    expect(prev[0]).toBe(at(2026, 12, 15, 15));
    expect(prev.every((t) => t % H === 0)).toBe(true);
  });

  it("moves with the minute, and keeps the hour axis without a calendar", () => {
    const a = resolvePeriod("last_24h", at(2026, 12, 17, 14, 23), "none", cut);
    const b = resolvePeriod("last_24h", at(2026, 12, 17, 14, 24), "none", cut);
    expect(b.current.from - a.current.from).toBe(60_000);
    expect(resolvePeriod("last_24h", at(2026, 12, 17, 14, 23)).current.to).toBe(at(2026, 12, 17, 15));
  });
});

describe("Last 7 / 30 days, This year, Last 12 months (C3)", () => {
  it("cuts the daily bars on production days, so the last bar is Today", () => {
    for (const [preset, n] of [
      ["last_7d", 7],
      ["last_30d", 30],
    ] as const) {
      const now = at(2026, 12, 17, 3);
      const r = resolvePeriod(preset, now, "previous", cut);
      const today = resolvePeriod("today", now, "none", cut).current;
      expect(r.current.to).toBe(today.to);
      expect(r.buckets).toHaveLength(n);
      expect(r.buckets.at(-1)).toBe(today.from);
      expect(r.current.from).toBe(today.from - (n - 1) * D);
      expect(r.previous).toMatchObject({ from: r.current.from - n * D, to: r.current.from });
    }
  });

  it("a dated change of the day start inside the range makes one 25 h day", () => {
    const changed = {
      ...cut,
      rules: [DEFAULT_CALENDAR_RULE, oneShift("2026-12-15", "07:00")],
    };
    const r = resolvePeriod("last_7d", at(2026, 12, 17, 12), "none", changed);
    expect(r.current).toMatchObject({ from: at(2026, 12, 11, 6), to: at(2026, 12, 18, 7) });
    expect(r.buckets[3]).toBe(at(2026, 12, 14, 6));
    expect(r.buckets[4]).toBe(at(2026, 12, 15, 7));
    expect(r.buckets[4]! - r.buckets[3]!).toBe(25 * H);
    const back = { ...cut, rules: [DEFAULT_CALENDAR_RULE, oneShift("2026-12-15", "05:00")] };
    const s = resolvePeriod("last_7d", at(2026, 12, 17, 12), "none", back).buckets;
    expect(s[4]! - s[3]!).toBe(23 * H);
  });

  it("starts This year at 06:00 on 1 January", () => {
    const after = resolvePeriod("this_year", at(2027, 1, 1, 6), "previous", cut);
    expect(after.current).toMatchObject({ from: at(2027, 1, 1, 6), to: at(2028, 1, 1, 6) });
    expect(after.previous!.from).toBe(at(2026, 1, 1, 6));
    expect(after.buckets).toHaveLength(12);
    expect(after.buckets[1]).toBe(at(2027, 2, 1, 6));
    const before = resolvePeriod("this_year", at(2027, 1, 1, 5, 59), "none", cut);
    expect(before.current).toMatchObject({ from: at(2026, 1, 1, 6), to: at(2027, 1, 1, 6) });
    expect(before.inProgressIndex).toBe(11);
  });

  it("uses production months for Last 12 months", () => {
    // 03:00 on 1 December is still production day 30 November
    const r = resolvePeriod("last_12m_over_prev", at(2026, 12, 1, 3), "none", cut);
    expect(r.current).toMatchObject({ from: at(2025, 12, 1, 6), to: at(2026, 12, 1, 6) });
    expect(r.previous).toMatchObject({ from: at(2024, 12, 1, 6), to: at(2025, 12, 1, 6) });
    expect(r.buckets).toHaveLength(12);
    expect(periodBucketStarts(r, r.previous!)).toHaveLength(12);
  });

  it("a site with a half-hour start keeps these four on midnight, and still works (C6)", () => {
    const half = { ...cut, rules: [oneShift(null, "06:30")] };
    for (const p of ["last_7d", "last_30d", "this_year", "last_12m_over_prev"] as PeriodPreset[]) {
      const r = resolvePeriod(p, at(2026, 12, 17, 12), "none", half);
      expect(r.cut).toBeNull();
      expect(r.current).toEqual(resolvePeriod(p, at(2026, 12, 17, 12)).current);
    }
    // an old half-hour rule that ended long ago does not hold the new ranges back
    const fixed = {
      ...cut,
      rules: [oneShift(null, "06:30"), oneShift("2024-01-01", "06:00")],
    };
    expect(resolvePeriod("last_7d", at(2026, 12, 17, 12), "none", fixed).cut).not.toBeNull();
  });
});

describe("cost periods (C5)", () => {
  const now = at(2026, 12, 17, 3);
  it("follows the production day, so cost and energy show the same Today", () => {
    for (const p of ["today", "yesterday", "this_week", "last_7d", "last_30d"] as PeriodPreset[]) {
      const used = costPeriodCut(p, now, cut);
      expect(resolvePeriod(p, now, "none", used).current).toEqual(
        resolvePeriod(p, now, "none", cut).current,
      );
    }
    expect(resolvePeriod("today", now, "none", costPeriodCut("today", now, cut)).current.from).toBe(
      productionDayAt(cut.rules, cut.timeZone, now).start,
    );
  });

  it("keeps the billing-month figures on the calendar month", () => {
    for (const p of ["this_month", "last_month", "this_year", "last_12m_over_prev"] as PeriodPreset[]) {
      expect(costPeriodCut(p, now, cut)).toBeUndefined();
    }
  });

  it("stays on midnight where a half-hour start cannot be priced by the hour", () => {
    const half = { ...cut, rules: [oneShift(null, "06:30")] };
    expect(costPeriodCut("today", now, half)).toBeUndefined();
  });
});

describe("whole-hour starts on save (C6)", () => {
  it("refuses a half-hour or quarter-hour day or shift start", () => {
    expect(calendarRuleProblems("06:30", oneShift(null, "06:30").shifts)[0]).toMatch(/whole hour/);
    const shifts = [
      { name: "A", start: "06:00", lengthMinutes: 510 },
      { name: "B", start: "14:30", lengthMinutes: 930 },
    ];
    expect(calendarRuleProblems("06:00", shifts).join(" ")).toMatch(/"B".*whole hour/);
    expect(calendarRuleProblems("07:00", oneShift(null, "07:00").shifts)).toEqual([]);
  });
});

describe("a production month bucket", () => {
  const row = (energy: string | null, complete = true) => ({
    ts: "2026-12-01T00:00:00.000Z",
    energy,
    nOk: 1,
    nGap: 0,
    nReset: 0,
    minutes: 60,
    expectedMinutes: 60,
    complete,
  });

  it("adds the parts of two calendar months, and is incomplete when a part is missing", () => {
    expect(sumToBucket([row("10"), row("2")], at(2026, 11, 1, 6), 2)).toMatchObject({
      energy: "12",
      complete: true,
    });
    expect(sumToBucket([row("10")], at(2026, 11, 1, 6), 2)!.complete).toBe(false);
    expect(sumToBucket([row(null)], at(2026, 11, 1, 6), 1)!.energy).toBeNull();
    expect(sumToBucket([], at(2026, 11, 1, 6), 1)).toBeNull();
  });
});

describe("a day start moved to 00:00 and back (06:00, 00:00, 06:00)", () => {
  const moved: PeriodCut = {
    rules: [
      DEFAULT_CALENDAR_RULE,
      oneShift("2026-03-01", "00:00"),
      oneShift("2026-09-01", "06:00"),
    ],
    timeZone: "Asia/Karachi",
  };

  it("a window that starts on a midnight day start is still cut on the production day", () => {
    const year = resolvePeriod("last_12m_over_prev", at(2026, 12, 17, 12), "none", moved);
    expect(year.buckets).toHaveLength(12);
    expect(windowOnProductionDay(moved, year.current.from, year.current.to)).toBe(true);
    expect(windowOnProductionDay(moved, at(2026, 8, 20), at(2026, 9, 10, 6))).toBe(true);
  });

  it("a bill month cut at midnight and a site at midnight only are not", () => {
    expect(windowOnProductionDay(cut, at(2026, 12, 1), at(2027, 1, 1))).toBe(false);
    const flat: PeriodCut = { rules: [oneShift(null, "00:00")], timeZone: "Asia/Karachi" };
    expect(windowOnProductionDay(flat, at(2026, 12, 1), at(2027, 1, 1))).toBe(false);
  });
});

describe("a time zone with a half-hour offset", () => {
  const india: PeriodCut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: "Asia/Kolkata" };

  it.each(["last_7d", "last_30d", "this_year", "last_12m_over_prev"] as const)(
    "keeps a figure for %s: midnight cuts",
    (preset) => {
      const r = resolvePeriod(preset, at(2026, 12, 17, 12), "none", india);
      expect(r.cut).toBeNull();
      expect(r.current.from).toBe(
        resolvePeriod(preset, at(2026, 12, 17, 12), "none").current.from,
      );
    },
  );

  it("cost periods stay at midnight too", () => {
    for (const preset of ["today", "this_week", "last_7d"] as const)
      expect(costPeriodCut(preset, at(2026, 12, 17, 12), india)).toBeUndefined();
  });
});

describe("a day start moved from 00:00 to 06:00 inside the month", () => {
  it("the calendar month is not a production-day window: it ends on a midnight that is no day start", () => {
    const moved: PeriodCut = {
      rules: [oneShift(null, "00:00"), oneShift("2026-12-15", "06:00")],
      timeZone: "Asia/Karachi",
    };
    expect(windowOnProductionDay(moved, at(2026, 12, 1), at(2027, 1, 1))).toBe(false);
  });
});
