import { describe, expect, it } from "vitest";
import {
  averageBasis,
  averageFigure,
  averageLabel,
  dataMinutesByHour,
  meterHoursOf,
  savedAverageFigure,
  unitsText,
  type CalendarCut,
  type HourCell,
  type MeterHours,
} from "./energyAverage";
import { DEFAULT_CALENDAR_RULE, type CalendarRule } from "./productionCalendar";
import type { EnergyBucket } from "./energy";

const KHI = "Asia/Karachi";
const HOUR = 3_600_000;
/** Karachi wall time to instant. */
const k = (s: string) => Date.parse(`${s}:00+05:00`);
const DEFAULT: CalendarCut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: KHI };

/** A meter that has data (full hours) in the given [from, to) Karachi ranges. */
const meter = (ranges: [string, string][]): Map<number, HourCell> => {
  const m = new Map<number, HourCell>();
  for (const [a, b] of ranges)
    for (let h = k(a); h < k(b); h += HOUR) m.set(h, { value: 1, minutes: 60 });
  return m;
};

// A 30-day production period: 1 to 30 Nov 2026, 06:00 to 06:00 (made on 5 Dec, so every day has started).
const FROM = k("2026-11-01T06:00");
const TO = k("2026-12-01T06:00");
const MADE = k("2026-12-05T06:00");
const days = (...d: number[]): [string, string][] =>
  d.map((n) => [
    `2026-11-${String(n).padStart(2, "0")}T06:00`,
    `2026-11-${String(n + 1).padStart(2, "0")}T06:00`,
  ]);

const basis = (
  meters: MeterHours[],
  over: Partial<Parameters<typeof averageBasis>[0]> = {},
) =>
  averageBasis({
    unit: "day",
    meters,
    from: FROM,
    to: TO,
    now: MADE,
    cut: DEFAULT,
    ...over,
  });

describe("average per production day", () => {
  it("data on 3 of 30 days: 4,941 / 3 = 1,647, not 4,941 / 20 = 247", () => {
    const b = basis([meter(days(5, 12, 20))]);
    expect(b.dataUnits).toBe(3);
    expect(b.periodUnits).toBe(30);
    const f = averageFigure(4941, b);
    expect(f.value).toBe(1647);
    expect(f.label).toBe("Average per production day");
    expect(f.note).toBe("data for 3 of 30 production days");
  });

  it("counts hours: 20.5 days of data in a 30-day period", () => {
    // 20 whole days and 12 more hours
    const b = basis([
      meter([
        ["2026-11-01T06:00", "2026-11-21T06:00"],
        ["2026-11-25T06:00", "2026-11-25T18:00"],
      ]),
    ]);
    expect(b.dataUnits).toBe(20.5);
    expect(averageFigure(2050, b)).toMatchObject({
      value: 100,
      note: "data for 20.5 of 30 production days",
    });
  });

  it("a part day counts as the part it covers", () => {
    const b = basis([meter([["2026-11-05T06:00", "2026-11-05T18:00"]])]);
    expect(b.dataUnits).toBe(0.5);
    expect(averageFigure(43.14, b).value).toBeCloseTo(86.28, 2);
  });

  it("no data: a dash and 'no data in this period', never 0", () => {
    const b = basis([meter([])]);
    expect(averageFigure(null, b)).toEqual({
      label: "Average per production day",
      value: null,
      note: "no data in this period",
    });
    expect(averageFigure(0, b).value).toBeNull();
  });

  it("one meter on the morning and another on the afternoon is a whole day, not half", () => {
    const b = basis([
      meter([["2026-11-05T06:00", "2026-11-05T18:00"]]),
      meter([["2026-11-05T18:00", "2026-11-06T06:00"]]),
    ]);
    expect(b.dataUnits).toBe(1);
  });

  it("two meters over the same hours count the hours once", () => {
    const b = basis([meter(days(5)), meter(days(5))]);
    expect(b.dataUnits).toBe(1);
  });

  it("an hour takes the largest covered minutes of any meter", () => {
    const h = k("2026-11-05T06:00");
    const a = new Map([[h, { value: 1, minutes: 20 }]]);
    const c = new Map([[h, { value: 1, minutes: 45 }]]);
    expect([...dataMinutesByHour([a, c], FROM, TO).values()]).toEqual([
      { minutes: 45, estimated: 0 },
    ]);
  });

  it("an hour without a value is not data, even with covered minutes", () => {
    const h = k("2026-11-05T06:00");
    const m = new Map([[h, { value: null, minutes: 60 }]]);
    expect(dataMinutesByHour([m], FROM, TO).size).toBe(0);
  });

  it("estimated (gap) minutes count as data and are named in the note", () => {
    // 3 h 10 min of the meter's 24 h are estimated; the energy service counts them in `minutes`
    const m = meter(days(5));
    for (const [at, est] of [
      ["10:00", 60],
      ["11:00", 60],
      ["12:00", 60],
      ["13:00", 10],
    ] as const)
      m.set(k(`2026-11-05T${at}`), {
        value: 1,
        minutes: 60,
        estimatedMinutes: est,
      });
    const b = basis([m]);
    expect(b.dataUnits).toBe(1);
    expect(b.estimatedMinutes).toBe(190);
    expect(averageFigure(240, b).note).toBe(
      "data for 1 of 30 production days. Includes 3 h 10 min of estimated energy (from meter counter)",
    );
  });

  it("an hour measured on one meter is not estimated because another meter estimated it", () => {
    const h = k("2026-11-05T06:00");
    const est = new Map([[h, { value: 1, minutes: 60, estimatedMinutes: 60 }]]);
    const real = new Map([[h, { value: 1, minutes: 60 }]]);
    expect(dataMinutesByHour([est, real], FROM, TO).get(h)).toEqual({
      minutes: 60,
      estimated: 0,
    });
  });

  it("a period still running counts to the time the report was made", () => {
    // report made at 18:00 on 10 Nov: the period has run 9.5 production days
    const now = k("2026-11-10T18:00");
    const b = basis([meter([["2026-11-01T06:00", "2026-11-10T18:00"]])], {
      now,
    });
    expect(b.periodUnits).toBe(9.5);
    expect(b.dataUnits).toBe(9.5);
    expect(averageFigure(95, b).note).toBe(
      "data for 9.5 of 9.5 production days, to date (as of 10 Nov, 18:00; shift B in progress)",
    );
  });

  it("data after the time of the report is not counted", () => {
    const now = k("2026-11-02T06:00");
    const b = basis([meter(days(1, 2, 3))], { now });
    expect(b.dataUnits).toBe(1);
    expect(b.periodUnits).toBe(1);
    expect(averageFigure(10, b).note).toBe(
      "data for 1 of 1 production day, to date (as of 2 Nov, 06:00; shift A in progress)",
    );
  });

  it("nothing has started: no period and no data", () => {
    const b = basis([meter(days(1))], { now: FROM });
    expect(b).toMatchObject({ dataUnits: 0, periodUnits: 0 });
  });

  it("a midnight-to-midnight period counts the same minutes as production days", () => {
    // 1 to 8 Nov midnight to midnight is 7 days of 24 h whichever way the days are cut
    const b = basis([meter([["2026-11-01T00:00", "2026-11-08T00:00"]])], {
      from: k("2026-11-01T00:00"),
      to: k("2026-11-08T00:00"),
    });
    expect(b.dataUnits).toBe(7);
    expect(b.periodUnits).toBe(7);
  });

  it("the production day follows the site calendar: a 25 h day counts as one day", () => {
    // from 10 Dec the day starts at 07:00, so the production day of 9 Dec runs 06:00 to 07:00 (25 h)
    const rules: CalendarRule[] = [
      DEFAULT_CALENDAR_RULE,
      {
        effectiveFrom: "2026-12-10",
        dayStart: "07:00",
        shifts: [
          { name: "A", start: "07:00", lengthMinutes: 480 },
          { name: "B", start: "15:00", lengthMinutes: 480 },
          { name: "C", start: "23:00", lengthMinutes: 480 },
        ],
      },
    ];
    const b = averageBasis({
      unit: "day",
      meters: [meter([["2026-12-09T06:00", "2026-12-10T07:00"]])],
      from: k("2026-12-09T06:00"),
      to: k("2026-12-10T07:00"),
      now: k("2026-12-12T00:00"),
      cut: { rules, timeZone: KHI },
    });
    expect(b.dataUnits).toBe(1);
    expect(b.periodUnits).toBe(1);
  });

  it("a day that starts off the hour shares its edge hour by the time spent in each day", () => {
    const rules: CalendarRule[] = [
      {
        ...DEFAULT_CALENDAR_RULE,
        dayStart: "06:30",
        shifts: [
          { name: "A", start: "06:30", lengthMinutes: 480 },
          { name: "B", start: "14:30", lengthMinutes: 480 },
          { name: "C", start: "22:30", lengthMinutes: 480 },
        ],
      },
    ];
    // one full hour 06:00-07:00: half in the day before, half in the day that starts at 06:30
    const b = averageBasis({
      unit: "day",
      meters: [meter([["2026-11-05T06:00", "2026-11-05T07:00"]])],
      from: k("2026-11-05T00:00"),
      to: k("2026-11-06T00:00"),
      now: MADE,
      cut: { rules, timeZone: KHI },
    });
    expect(b.dataUnits).toBeCloseTo(1 / 24, 6);
    expect(b.periodUnits).toBeCloseTo(1, 6);
  });
});

describe("average per hour and per month", () => {
  it("hour: total / hours with data, labelled per hour", () => {
    const b = basis([meter([["2026-11-05T06:00", "2026-11-05T10:00"]])], {
      unit: "hour",
      from: k("2026-11-05T06:00"),
      to: k("2026-11-06T06:00"),
      now: k("2026-11-05T12:00"),
    });
    expect(b.dataUnits).toBe(4);
    expect(b.periodUnits).toBe(6);
    const f = averageFigure(100, b);
    expect(f.label).toBe("Average per hour");
    expect(f.value).toBe(25);
    expect(f.note).toBe(
      "data for 4 of 6 hours, to date (as of 5 Nov, 12:00; shift A in progress)",
    );
  });

  it("hour: a partial hour counts its minutes", () => {
    const m = new Map([[k("2026-11-05T06:00"), { value: 1, minutes: 30 }]]);
    const b = basis([m], {
      unit: "hour",
      from: k("2026-11-05T06:00"),
      to: k("2026-11-05T08:00"),
    });
    expect(b.dataUnits).toBe(0.5);
  });

  it("month: counts production months (from the 1st at 06:00), labelled per month", () => {
    // Jan to Mar 2026, data for all of Jan and half of Feb
    const m = new Map<number, HourCell>();
    for (let h = k("2026-01-01T06:00"); h < k("2026-02-01T06:00"); h += HOUR)
      m.set(h, { value: 1, minutes: 60 });
    for (let i = 0; i < (28 * 24) / 2; i++)
      m.set(k("2026-02-01T06:00") + i * HOUR, { value: 1, minutes: 60 });
    const b = averageBasis({
      unit: "month",
      meters: [m],
      from: k("2026-01-01T06:00"),
      to: k("2026-04-01T06:00"),
      now: k("2026-06-01T00:00"),
      cut: DEFAULT,
    });
    expect(b.dataUnits).toBeCloseTo(1.5, 6);
    expect(b.periodUnits).toBeCloseTo(3, 6);
    const f = averageFigure(300, b);
    expect(f.label).toBe("Average per month");
    expect(f.value).toBeCloseTo(200, 6);
    expect(f.note).toBe("data for 1.5 of 3 months");
  });
});

describe("saved documents", () => {
  const b = basis([meter(days(5))]);
  it("a document with a basis shows the new figure", () => {
    expect(
      savedAverageFigure(b, 48, { label: "Average per day", value: 1 }),
    ).toMatchObject({ label: "Average per production day", value: 48 });
  });
  it("a document saved before keeps its figure and label, with a dash note", () => {
    expect(
      savedAverageFigure(undefined, 48, {
        label: "Average per day",
        value: 1.6,
      }),
    ).toEqual({ label: "Average per day", value: 1.6, note: "—" });
  });
});

describe("helpers", () => {
  it("labels and one-decimal text", () => {
    expect(averageLabel("hour")).toBe("Average per hour");
    expect(averageLabel("day")).toBe("Average per production day");
    expect(averageLabel("month")).toBe("Average per month");
    expect(unitsText(20.5)).toBe("20.5");
    expect(unitsText(30)).toBe("30");
    expect(unitsText(20.04)).toBe("20");
    // one minute of data is not "0" (a tiny but real figure)
    expect(unitsText(1 / 1440)).toBe("<0.1");
    expect(unitsText(0)).toBe("0");
  });

  it("one minute of data in a 30-day period reads '<0.1 of 30' and the running period is named only while running", () => {
    const b = basis([meter([["2026-11-03T08:00", "2026-11-03T08:01"]])], {
      now: k("2026-12-01T06:00"),
    });
    expect(b.running).toBeUndefined();
    expect(averageFigure(0.1, b).note).toBe(
      "data for <0.1 of 30 production days",
    );
  });

  it("a running period without a shift in progress names only the time", () => {
    const now = k("2026-11-10T18:00");
    const cut = {
      rules: [{ ...DEFAULT_CALENDAR_RULE, shifts: [] }],
      timeZone: "Asia/Karachi",
    };
    const b = averageBasis({
      unit: "day",
      meters: [],
      from: k("2026-11-01T06:00"),
      to: k("2026-12-01T06:00"),
      now,
      cut,
    });
    expect(b.running).toEqual({ asOf: "10 Nov, 18:00", shift: null });
    expect(averageFigure(1, { ...b, dataUnits: 1 }).note).toBe(
      "data for 1 of 9.5 production days, to date (as of 10 Nov, 18:00)",
    );
  });

  it("meterHoursOf reads value, minutes and estimated minutes of one device and tag", () => {
    const bucket = (
      ts: string,
      minutes: number,
      nGap: number,
    ): EnergyBucket => ({
      ts,
      energy: "5000",
      nOk: minutes - nGap,
      nGap,
      nReset: 0,
      minutes,
      expectedMinutes: 60,
      complete: false,
    });
    const devices = [
      {
        deviceId: "a",
        tagKey: "e_act_del",
        unit: "Wh",
        series: [bucket("2026-11-05T01:00:00.000Z", 60, 10)],
      },
      { deviceId: "b", tagKey: "e_act_del", unit: "Wh", series: [] },
    ];
    const m = meterHoursOf(
      devices,
      "a",
      "e_act_del",
      (b) => Number(b.energy) / 1000,
    );
    expect(m.get(Date.parse("2026-11-05T01:00:00.000Z"))).toEqual({
      value: 5,
      minutes: 60,
      estimatedMinutes: 10,
    });
    expect(meterHoursOf(devices, "a", "e_react_del", () => 1).size).toBe(0);
  });
});
