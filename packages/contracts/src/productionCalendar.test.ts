import { describe, expect, it } from "vitest";
import {
  CalendarRuleInputSchema,
  DEFAULT_CALENDAR_RULE,
  addLabelDays,
  MAX_DAYS_BETWEEN,
  calendarEditProblem,
  calendarRuleProblems,
  changeTouchesPast,
  needsSubHourData,
  productionDayAt,
  productionDayByLabel,
  productionDayLabels,
  productionDaysBetween,
  productionMonthAt,
  shiftAt,
  shiftsOfDay,
  todayLabel,
  zonedToInstant,
  type CalendarRule,
} from "./productionCalendar";

const KHI = "Asia/Karachi";
const iso = (ms: number) => new Date(ms).toISOString();
/** Karachi wall time to instant. */
const k = (s: string) => Date.parse(`${s}:00+05:00`);
const DEFAULT: CalendarRule[] = [DEFAULT_CALENDAR_RULE];

const rule = (
  effectiveFrom: string | null,
  dayStart: string,
  shifts: [string, string, number][],
): CalendarRule => ({
  effectiveFrom,
  dayStart,
  shifts: shifts.map(([name, start, lengthMinutes]) => ({
    name,
    start,
    lengthMinutes,
  })),
});

describe("production day (default 06:00, A/B/C)", () => {
  it("is labelled by the date it starts and runs 06:00 to 06:00 site time", () => {
    const d = productionDayAt(DEFAULT, KHI, k("2026-12-17T21:00"));
    expect(d.label).toBe("2026-12-17");
    expect(iso(d.start)).toBe("2026-12-17T01:00:00.000Z");
    expect(iso(d.end)).toBe("2026-12-18T01:00:00.000Z");
  });

  it("puts the small hours of 18 Dec into the production day of 17 Dec", () => {
    expect(productionDayAt(DEFAULT, KHI, k("2026-12-18T05:59")).label).toBe(
      "2026-12-17",
    );
    expect(productionDayAt(DEFAULT, KHI, k("2026-12-18T06:00")).label).toBe(
      "2026-12-18",
    );
  });

  it("uses an empty calendar as the default rule", () => {
    expect(productionDayAt([], KHI, k("2026-12-18T05:00")).label).toBe(
      "2026-12-17",
    );
  });

  it("cuts a shift that crosses midnight: shift C of 17 Dec ends at 06:00 on 18 Dec", () => {
    const spans = shiftsOfDay(DEFAULT, KHI, "2026-12-17");
    expect(spans.map((s) => s.name)).toEqual(["A", "B", "C"]);
    const c = spans[2]!;
    expect(iso(c.start)).toBe("2026-12-17T17:00:00.000Z"); // 22:00 site time
    expect(iso(c.end)).toBe("2026-12-18T01:00:00.000Z"); // 06:00 on 18 Dec
    expect(shiftAt(DEFAULT, KHI, k("2026-12-18T01:30")).shift.name).toBe("C");
    expect(shiftAt(DEFAULT, KHI, k("2026-12-18T01:30")).day.label).toBe(
      "2026-12-17",
    );
    expect(shiftAt(DEFAULT, KHI, k("2026-12-18T06:00")).shift.name).toBe("A");
    expect(shiftAt(DEFAULT, KHI, k("2026-12-17T14:00")).shift.name).toBe("B");
  });

  it("shifts tile the day without gaps", () => {
    const spans = shiftsOfDay(DEFAULT, KHI, "2026-12-17");
    const day = productionDayByLabel(DEFAULT, KHI, "2026-12-17");
    expect(spans[0]!.start).toBe(day.start);
    expect(spans[0]!.end).toBe(spans[1]!.start);
    expect(spans[1]!.end).toBe(spans[2]!.start);
    expect(spans[2]!.end).toBe(day.end);
  });
});

describe("other setups", () => {
  const two12 = [
    rule(null, "07:00", [
      ["Day", "07:00", 720],
      ["Night", "19:00", 720],
    ]),
  ];
  const eight = [
    rule(null, "08:00", [
      ["A", "08:00", 480],
      ["B", "16:00", 480],
      ["C", "00:00", 480],
    ]),
  ];

  it("handles a 2 x 12 h setup from 07:00", () => {
    const spans = shiftsOfDay(two12, KHI, "2026-12-17");
    expect(spans.map((s) => s.name)).toEqual(["Day", "Night"]);
    expect(iso(spans[0]!.start)).toBe("2026-12-17T02:00:00.000Z");
    expect(iso(spans[1]!.start)).toBe("2026-12-17T14:00:00.000Z");
    expect(iso(spans[1]!.end)).toBe("2026-12-18T02:00:00.000Z");
    expect(shiftAt(two12, KHI, k("2026-12-18T03:00")).shift.name).toBe("Night");
    expect(shiftAt(two12, KHI, k("2026-12-18T03:00")).day.label).toBe(
      "2026-12-17",
    );
    expect(productionDayAt(two12, KHI, k("2026-12-17T06:59")).label).toBe(
      "2026-12-16",
    );
    expect(productionDayAt(two12, KHI, k("2026-12-17T07:00")).label).toBe(
      "2026-12-17",
    );
  });

  it("handles an 08:00 start with a shift starting at midnight inside the day", () => {
    const spans = shiftsOfDay(eight, KHI, "2026-12-17");
    expect(iso(spans[0]!.start)).toBe("2026-12-17T03:00:00.000Z");
    expect(iso(spans[1]!.start)).toBe("2026-12-17T11:00:00.000Z"); // 16:00
    expect(iso(spans[2]!.start)).toBe("2026-12-17T19:00:00.000Z"); // 00:00 on 18 Dec
    expect(iso(spans[2]!.end)).toBe("2026-12-18T03:00:00.000Z");
    expect(productionDayAt(eight, KHI, k("2026-12-18T00:30")).label).toBe(
      "2026-12-17",
    );
    expect(shiftAt(eight, KHI, k("2026-12-18T00:30")).shift.name).toBe("C");
  });

  it("handles a 07:00 start with three shifts", () => {
    const seven = [
      rule(null, "07:00", [
        ["A", "07:00", 480],
        ["B", "15:00", 480],
        ["C", "23:00", 480],
      ]),
    ];
    expect(shiftAt(seven, KHI, k("2026-12-17T23:30")).shift.name).toBe("C");
    expect(shiftAt(seven, KHI, k("2026-12-18T06:59")).day.label).toBe(
      "2026-12-17",
    );
  });
});

describe("a change of day start on a date (effective dating)", () => {
  const cal = [
    DEFAULT_CALENDAR_RULE,
    rule("2026-12-20", "07:00", [
      ["Day", "07:00", 720],
      ["Night", "19:00", 720],
    ]),
  ];

  it("never rewrites the days before the date", () => {
    const before = productionDayByLabel(cal, KHI, "2026-12-18");
    const same = productionDayByLabel(DEFAULT, KHI, "2026-12-18");
    expect(before).toEqual({ ...same, dayStart: "06:00" });
    expect(shiftsOfDay(cal, KHI, "2026-12-18")).toEqual(
      shiftsOfDay(DEFAULT, KHI, "2026-12-18"),
    );
    expect(productionDayAt(cal, KHI, k("2026-12-19T10:00")).label).toBe(
      "2026-12-19",
    );
  });

  it("starts the new day at the new time and stretches the last old day to meet it", () => {
    const old = productionDayByLabel(cal, KHI, "2026-12-19");
    expect(iso(old.start)).toBe("2026-12-19T01:00:00.000Z"); // 06:00
    expect(iso(old.end)).toBe("2026-12-20T02:00:00.000Z"); // 07:00 on the 20th: a 25 h day
    const spans = shiftsOfDay(cal, KHI, "2026-12-19");
    expect(spans.map((s) => s.name)).toEqual(["A", "B", "C"]);
    expect(spans[2]!.end).toBe(old.end);
    // 06:30 on the 20th still belongs to the 19th, 07:00 starts the 20th
    expect(productionDayAt(cal, KHI, k("2026-12-20T06:30")).label).toBe(
      "2026-12-19",
    );
    expect(productionDayAt(cal, KHI, k("2026-12-20T07:00")).label).toBe(
      "2026-12-20",
    );
    expect(shiftsOfDay(cal, KHI, "2026-12-20").map((s) => s.name)).toEqual([
      "Day",
      "Night",
    ]);
  });

  it("shortens the last old day when the day start moves earlier, dropping a shift that no longer fits", () => {
    const early = [
      DEFAULT_CALENDAR_RULE,
      rule("2026-12-20", "05:00", [
        ["A", "05:00", 480],
        ["B", "13:00", 480],
        ["C", "21:00", 480],
      ]),
    ];
    const d = productionDayByLabel(early, KHI, "2026-12-19");
    expect(iso(d.end)).toBe("2026-12-20T00:00:00.000Z"); // 05:00 on the 20th
    expect(shiftsOfDay(early, KHI, "2026-12-19").at(-1)!.end).toBe(d.end);
    const veryEarly = [
      DEFAULT_CALENDAR_RULE,
      rule("2026-12-20", "00:00", [
        ["A", "00:00", 720],
        ["B", "12:00", 720],
      ]),
    ];
    const spans = shiftsOfDay(veryEarly, KHI, "2026-12-19");
    expect(spans.map((s) => s.name)).toEqual(["A", "B", "C"]);
    expect(spans[2]!.end).toBe(
      productionDayByLabel(veryEarly, KHI, "2026-12-19").end,
    );
  });

  it("covers every instant exactly once across the change", () => {
    const days = productionDaysBetween(
      cal,
      KHI,
      k("2026-12-18T00:00"),
      k("2026-12-23T00:00"),
    );
    expect(days.map((d) => d.label)).toEqual([
      "2026-12-17",
      "2026-12-18",
      "2026-12-19",
      "2026-12-20",
      "2026-12-21",
      "2026-12-22",
    ]);
    for (let i = 1; i < days.length; i++)
      expect(days[i]!.start).toBe(days[i - 1]!.end);
  });
});

describe("time zones", () => {
  it("uses the given zone and does not assume UTC+5", () => {
    const utc = productionDayAt(
      DEFAULT,
      "UTC",
      Date.parse("2026-12-17T05:00:00Z"),
    );
    expect(utc.label).toBe("2026-12-16");
    expect(iso(utc.start)).toBe("2026-12-16T06:00:00.000Z");
  });

  it("follows daylight saving: 06:00 local is a different UTC hour in summer and winter", () => {
    const ny = "America/New_York";
    expect(iso(productionDayByLabel(DEFAULT, ny, "2026-01-15").start)).toBe(
      "2026-01-15T11:00:00.000Z",
    );
    expect(iso(productionDayByLabel(DEFAULT, ny, "2026-07-15").start)).toBe(
      "2026-07-15T10:00:00.000Z",
    );
    // the day of the spring change is 23 h long
    const d = productionDayByLabel(DEFAULT, ny, "2026-03-07");
    expect((d.end - d.start) / 3_600_000).toBe(23);
    expect(zonedToInstant(2026, 3, 7, 6 * 60, ny)).toBe(d.start);
  });

  it("flags half-hour boundaries and half-hour zones as needing finer data", () => {
    expect(needsSubHourData(DEFAULT, KHI, "2026-12-17")).toBe(false);
    const half = [
      rule(null, "06:30", [
        ["A", "06:30", 480],
        ["B", "14:30", 480],
        ["C", "22:30", 480],
      ]),
    ];
    expect(needsSubHourData(half, KHI, "2026-12-17")).toBe(true);
    expect(needsSubHourData(DEFAULT, "Asia/Kolkata", "2026-12-17")).toBe(true);
  });
});

describe("months and averages", () => {
  it("starts a production month on the 1st at the day start", () => {
    const m = productionMonthAt(DEFAULT, KHI, k("2026-12-01T05:00"));
    expect(m.month).toBe("2026-11");
    expect(iso(m.end)).toBe("2026-12-01T01:00:00.000Z");
    expect(productionMonthAt(DEFAULT, KHI, k("2026-12-01T06:00")).month).toBe(
      "2026-12",
    );
  });

  it("lists the production days that hold instants", () => {
    const labels = productionDayLabels(DEFAULT, KHI, [
      k("2026-12-17T07:00"),
      k("2026-12-18T02:00"), // still the 17th
      k("2026-12-18T09:00"),
    ]);
    expect(labels).toEqual(["2026-12-17", "2026-12-18"]);
  });

  it("labels today with the day start", () => {
    expect(todayLabel("06:00")).toBe("Today (since 06:00)");
    expect(addLabelDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("rule validation", () => {
  const ok = {
    effectiveFrom: "2026-12-20",
    dayStart: "07:00",
    shifts: DEFAULT_CALENDAR_RULE.shifts,
  };
  it("accepts the default shifts only when they start at the day start", () => {
    expect(CalendarRuleInputSchema.safeParse(ok).success).toBe(false);
    expect(calendarRuleProblems("06:00", DEFAULT_CALENDAR_RULE.shifts)).toEqual(
      [],
    );
    expect(
      CalendarRuleInputSchema.safeParse({
        effectiveFrom: "2026-12-20",
        dayStart: "07:00",
        shifts: [
          { name: "Day", start: "07:00", lengthMinutes: 720 },
          { name: "Night", start: "19:00", lengthMinutes: 720 },
        ],
      }).success,
    ).toBe(true);
  });

  it("rejects gaps, a short total, repeated names and odd minutes", () => {
    const s = (name: string, start: string, lengthMinutes: number) => ({
      name,
      start,
      lengthMinutes,
    });
    expect(
      calendarRuleProblems("06:00", [
        s("A", "06:00", 480),
        s("B", "15:00", 480),
      ]).length,
    ).toBeGreaterThan(0);
    expect(calendarRuleProblems("06:00", [s("A", "06:00", 480)])[0]).toMatch(
      /24 hours/,
    );
    expect(
      calendarRuleProblems("06:00", [
        s("A", "06:00", 720),
        s("a", "18:00", 720),
      ]).join(" "),
    ).toMatch(/used twice/);
    expect(
      calendarRuleProblems("06:07", [s("A", "06:07", 1440)]).join(" "),
    ).toMatch(/15 minutes/);
    expect(calendarRuleProblems("06:00", [s("A", "06:00", 1440)])).toEqual([]);
  });
});

describe("range limit and past-safe changes", () => {
  it("throws instead of stopping silently past the day limit", () => {
    const from = k("2026-01-01T00:00");
    expect(() => productionDaysBetween(DEFAULT, KHI, from, from + (MAX_DAYS_BETWEEN + 5) * 86_400_000)).toThrow(RangeError);
    expect(productionDaysBetween(DEFAULT, KHI, from, from + 10 * 86_400_000)).toHaveLength(11);
  });

  it("moves a skipped wall time forward by the size of the gap", () => {
    // New York, 8 Mar 2026: 02:00 jumps to 03:00, so 02:30 shows as 03:30
    expect(iso(zonedToInstant(2026, 3, 8, 150, "America/New_York"))).toBe("2026-03-08T07:30:00.000Z");
  });

  it("refuses a change that would move hours that already ran", () => {
    const now = k("2026-12-19T05:30"); // still production day 18 Dec
    const earlier = [DEFAULT_CALENDAR_RULE, rule("2026-12-19", "00:00", [["A", "00:00", 1440]])];
    expect(changeTouchesPast(DEFAULT, earlier, KHI, "2026-12-19", now)).toBe(k("2026-12-19T00:00"));
    const later = [DEFAULT_CALENDAR_RULE, rule("2026-12-20", "07:00", [["A", "07:00", 1440]])];
    expect(changeTouchesPast(DEFAULT, later, KHI, "2026-12-20", now)).toBeNull();
    // 06:30 on the 19th: the new day (07:00) would pull 06:00-06:30 of day 19 back into day 18
    const moved = [DEFAULT_CALENDAR_RULE, rule("2026-12-19", "07:00", [["A", "07:00", 1440]])];
    expect(changeTouchesPast(DEFAULT, moved, KHI, "2026-12-19", k("2026-12-19T06:30"))).toBe(k("2026-12-19T06:00"));
  });

describe("calendarEditProblem", () => {
  const r = (from: string, start: string) => rule(from, start, [["A", start, 1440]]);
  const stored = [DEFAULT_CALENDAR_RULE, r("2026-12-20", "23:00")];
  const now = k("2026-12-20T07:00"); // production day 19 Dec
  it("refuses a delete or a later move of a rule whose first day already runs under the new cut", () => {
    expect(calendarEditProblem(stored, { oldFrom: "2026-12-20" }, KHI, now)).toMatch(/already run/);
    expect(calendarEditProblem(stored, { oldFrom: "2026-12-20", next: r("2026-12-22", "23:00") }, KHI, now)).toMatch(/already run/);
  });
  it("lets a rename (same date and start) through and an add from a later day", () => {
    expect(calendarEditProblem(stored, { oldFrom: "2026-12-20", next: r("2026-12-20", "23:00") }, KHI, now)).toBeNull();
    expect(calendarEditProblem(stored, { next: r("2026-12-25", "07:00") }, KHI, now)).toBeNull();
  });
});
});

describe("first rule and empty days", () => {
  it("refuses to change or delete the first rule", () => {
    const stored = [DEFAULT_CALENDAR_RULE];
    const now = k("2026-12-20T07:00");
    expect(calendarEditProblem(stored, { oldFrom: null }, KHI, now)).toMatch(/first rule/);
    expect(
      calendarEditProblem(stored, { oldFrom: null, next: rule("2026-12-25", "07:00", [["A", "07:00", 1440]]) }, KHI, now),
    ).toMatch(/first rule/);
  });
  it("a delete message has no effectiveFrom prefix", () => {
    const stored = [DEFAULT_CALENDAR_RULE, rule("2026-12-20", "23:00", [["A", "23:00", 1440]])];
    expect(calendarEditProblem(stored, { oldFrom: "2026-12-20" }, KHI, k("2026-12-20T07:00"))).not.toMatch(/^effectiveFrom/);
  });
  it("shiftAt does not crash on a day that has no length", () => {
    // Pacific/Apia skipped 30 Dec 2011 entirely
    const apia = "Pacific/Apia";
    const ms = Date.parse("2011-12-30T12:00:00Z");
    const r = shiftAt(DEFAULT, apia, ms);
    expect(r.shift.end).toBeGreaterThanOrEqual(r.shift.start);
  });
});

describe("zonedToInstant at a clock change", () => {
  const iso = (t: number) => new Date(t).toISOString();

  it("moves a skipped wall time forward by the size of the gap", () => {
    // Cairo, 24 April 2026: 00:00 jumps to 01:00
    expect(iso(zonedToInstant(2026, 4, 24, 0, "Africa/Cairo"))).toBe(
      "2026-04-23T22:00:00.000Z",
    );
    expect(iso(zonedToInstant(2026, 4, 24, 30, "Africa/Cairo"))).toBe(
      "2026-04-23T22:30:00.000Z",
    );
    // Karachi had summer time in 2009
    expect(iso(zonedToInstant(2009, 4, 15, 0, "Asia/Karachi"))).toBe(
      "2009-04-14T19:00:00.000Z",
    );
  });

  it("gives the first of a repeated wall time", () => {
    expect(iso(zonedToInstant(2021, 10, 29, 0, "Asia/Amman"))).toBe(
      "2021-10-28T21:00:00.000Z",
    );
    expect(iso(zonedToInstant(2026, 11, 1, 0, "America/Havana"))).toBe(
      "2026-11-01T04:00:00.000Z",
    );
  });
});
