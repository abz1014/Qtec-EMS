import { describe, expect, it } from "vitest";
import {
  averageFromMinutes,
  averagePerDay,
  bucketCapMinutes,
  coveredMinutesByBucket,
  dataMinutesPerBucket,
  daysText,
  type AverageDoc,
} from "./energyAverage";

// A 30-day period (1 to 30 Nov 2026, Pakistan time), made on 5 Dec so every day has started.
const FROM = "2026-11-01T00:00:00+05:00";
const TO = "2026-12-01T00:00:00+05:00";
const MADE = "2026-12-05T00:00:00+05:00";
const dayTs = (n: number) =>
  new Date(Date.parse(FROM) + (n - 1) * 86_400_000).toISOString();
const doc = (
  days: [day: number, kwh: number | null, minutes?: number][],
  over: Partial<AverageDoc> = {},
): AverageDoc => ({
  period: { from: FROM, to: TO },
  generatedAt: MADE,
  buckets: days.map(([d, kwh, minutes]) => ({
    ts: dayTs(d),
    values: [kwh],
    ...(minutes === undefined ? {} : { dataMinutes: minutes }),
  })),
  ...over,
});

describe("averagePerDay", () => {
  it("data on 3 of 30 days: 4,941 / 3 = 1,647, not 4,941 / 20 = 247", () => {
    // days 5, 12, 20 with 1,647 kWh each, 1,440 minutes each: 3 x 1,440 / 1,440 = 3 days
    const r = averagePerDay(
      doc([
        [5, 1647, 1440],
        [12, 1647, 1440],
        [20, 1647, 1440],
      ]),
      4941,
    );
    expect(r.value).toBe(1647);
    expect(r.dataDays).toBe(3);
    expect(r.periodDays).toBe(30);
    expect(r.text).toBe("data for 3 of 30 days");
  });

  it("an empty first week: 23 days with data (8 to 30), 2,300 / 23 = 100", () => {
    const days: [number, number, number][] = [];
    for (let d = 8; d <= 30; d++) days.push([d, 100, 1440]);
    const r = averagePerDay(doc(days), 2300);
    expect(r.value).toBe(100);
    expect(r.text).toBe("data for 23 of 30 days");
  });

  it("an empty middle day: 29 days with data, 2,900 / 29 = 100", () => {
    const days: [number, number, number][] = [];
    for (let d = 1; d <= 30; d++) if (d !== 15) days.push([d, 100, 1440]);
    const r = averagePerDay(doc(days), 2900);
    expect(r.value).toBe(100);
    expect(r.text).toBe("data for 29 of 30 days");
  });

  it("a part day: 24 h + 12 h = 36 h = 1.5 days, 360 / 1.5 = 240", () => {
    const r = averagePerDay(
      doc([
        [1, 240, 1440],
        [2, 120, 720],
      ]),
      360,
    );
    expect(r.value).toBe(240);
    expect(r.dataDays).toBe(1.5);
    expect(r.text).toBe("data for 1.5 of 30 days");
  });

  it("20.5 days of data shows one decimal: 20 days + 12 h", () => {
    const days: [number, number, number][] = [];
    for (let d = 1; d <= 20; d++) days.push([d, 10, 1440]);
    days.push([21, 5, 720]);
    // total 205 kWh over 20.5 days = 10 per day
    const r = averagePerDay(doc(days), 205);
    expect(r.value).toBe(10);
    expect(r.text).toBe("data for 20.5 of 30 days");
  });

  it("no data at all: no value (a dash, never 0) and the plain reason", () => {
    expect(averagePerDay(doc([]), null)).toEqual({
      value: null,
      dataDays: 0,
      periodDays: 30,
      text: "no data in this period",
    });
    expect(averagePerDay(doc([[3, null, 0]]), null).value).toBeNull();
    expect(averagePerDay(doc([[3, null, 0]]), 10).text).toBe(
      "no data in this period",
    );
  });

  it("a period still running is cut at the time of the report: 12 h of 12 h", () => {
    // made at 12:00 on 1 Nov, 12 h elapsed (0.5 day), 12 h of data, 60 kWh -> 120 per day
    const r = averagePerDay(
      doc([[1, 60, 720]], { generatedAt: "2026-11-01T12:00:00+05:00" }),
      60,
    );
    expect(r.value).toBe(120);
    expect(r.text).toBe("data for 0.5 of 0.5 days");
  });

  it("a one-day period reads 'day'", () => {
    const r = averagePerDay(
      doc([[1, 24, 1440]], {
        period: { from: FROM, to: "2026-11-02T00:00:00+05:00" },
      }),
      24,
    );
    expect(r.text).toBe("data for 1 of 1 day");
  });

  it("an older saved document (no dataMinutes) counts each bucket with a value as its whole length", () => {
    // day 1 and day 2 have values (2 x 1,440 min = 2 days), day 3 is empty; 200 kWh / 2 days = 100
    const r = averagePerDay(
      doc([
        [1, 100],
        [2, 100],
        [3, null],
      ]),
      200,
    );
    expect(r.value).toBe(100);
    expect(r.text).toBe("data for 2 of 30 days");
  });

  it("an older document's last bucket ends at the time the report was made, not at the period end", () => {
    // made at 06:00 on day 1: the one bucket with a value counts 6 h = 0.25 day, 10 kWh / 0.25 = 40
    const r = averagePerDay(
      doc([[1, 10]], { generatedAt: "2026-11-01T06:00:00+05:00" }),
      10,
    );
    expect(r.value).toBe(40);
  });

  it("data hours never exceed the period (a damaged count is capped)", () => {
    const r = averagePerDay(
      doc([[1, 10, 1440]], { generatedAt: "2026-11-01T06:00:00+05:00" }),
      10,
    );
    // 6 h elapsed = 0.25 day; the 1,440 minutes are cut to 360 -> 10 / 0.25 = 40
    expect(r.value).toBe(40);
    expect(r.text).toBe("data for 0.3 of 0.3 days");
  });
});

describe("bucketCapMinutes", () => {
  it("is the bucket length cut to the period and to now", () => {
    const D = 86_400_000;
    const t0 = Date.parse(FROM);
    // days 1, 2, 3 of a period that ends at the start of day 4; now is noon on day 3
    expect(
      bucketCapMinutes([t0, t0 + D, t0 + 2 * D], t0, t0 + 3 * D, t0 + 2.5 * D),
    ).toEqual([1440, 1440, 720]);
    // a first bucket that starts before the period: only the part inside counts (18 h)
    expect(
      bucketCapMinutes(
        [t0 - 6 * 3_600_000],
        t0,
        t0 + D - 6 * 3_600_000,
        t0 + 9 * D,
      ),
    ).toEqual([1080]);
  });
});

describe("dataMinutesPerBucket", () => {
  const c = (value: number | null, minutes: number) => ({ value, minutes });

  it("a bucket takes at most its own length", () => {
    expect(
      dataMinutesPerBucket([[c(5, 4320), c(null, 0)]], [1440, 1440]),
    ).toEqual([1440, 0]);
  });

  it("a meter with no value in a bucket gives it nothing, whatever its minutes say", () => {
    expect(dataMinutesPerBucket([[c(null, 600)], []], [1440])).toEqual([0]);
  });

  it("two meters on one bucket: the largest minutes (the hour-level union is coveredMinutesByBucket)", () => {
    expect(
      dataMinutesPerBucket(
        [
          [c(50, 720), c(50, 720)],
          [c(100, 1440), c(null, 0)],
        ],
        [1440, 1440],
      ),
    ).toEqual([1440, 720]);
  });
});

describe("coveredMinutesByBucket (the union of hours across meters)", () => {
  const H = 3_600_000;
  const t0 = Date.parse(FROM);
  const D = 24 * H;
  const hours = (list: [hour: number, minutes: number][]) =>
    new Map(
      list.map(([h, minutes]) => [t0 + h * H, { value: 1, minutes }] as const),
    );
  const days = [t0, t0 + D];

  it("A has the morning, B the afternoon = the whole day (the largest-meter rule gave half)", () => {
    const a = hours([...Array(12).keys()].map((h) => [h, 60]));
    const b = hours([...Array(12).keys()].map((h) => [h + 12, 60]));
    // 12 h + 12 h = 24 h = 1,440 minutes in day 1, none in day 2
    expect(
      coveredMinutesByBucket([a, b], days, t0, t0 + 2 * D, t0 + 3 * D),
    ).toEqual([1440, 0]);
  });

  it("two meters that both cover an hour count it once", () => {
    expect(
      coveredMinutesByBucket(
        [hours([[0, 60]]), hours([[0, 60]])],
        days,
        t0,
        t0 + 2 * D,
        t0 + 3 * D,
      ),
    ).toEqual([60, 0]);
  });

  it("for one hour the larger covered minutes of the meters count", () => {
    expect(
      coveredMinutesByBucket(
        [hours([[0, 30]]), hours([[0, 45]])],
        days,
        t0,
        t0 + 2 * D,
        t0 + 3 * D,
      ),
    ).toEqual([45, 0]);
  });

  it("the same period at hour, day and month buckets gives the same total", () => {
    const a = hours([...Array(30).keys()].map((h) => [h, 60]));
    const sum = (x: number[]) => x.reduce((p, q) => p + q, 0);
    const hourStarts = [...Array(48).keys()].map((h) => t0 + h * H);
    const hr = coveredMinutesByBucket(
      [a],
      hourStarts,
      t0,
      t0 + 2 * D,
      t0 + 3 * D,
    );
    const dy = coveredMinutesByBucket([a], days, t0, t0 + 2 * D, t0 + 3 * D);
    const mo = coveredMinutesByBucket([a], [t0], t0, t0 + 2 * D, t0 + 3 * D);
    expect([sum(hr), sum(dy), sum(mo)]).toEqual([1800, 1800, 1800]);
  });
});

describe("averageFromMinutes", () => {
  it("is total / (minutes / 1440)", () => {
    expect(averageFromMinutes(300, 7200, 43200).value).toBe(60); // 5 days of data
  });
});

describe("daysText", () => {
  it("one decimal, whole numbers without .0", () => {
    expect(daysText(30)).toBe("30");
    expect(daysText(20.5)).toBe("20.5");
    expect(daysText(20.04)).toBe("20");
    expect(daysText(1 / 3)).toBe("0.3");
  });
});
