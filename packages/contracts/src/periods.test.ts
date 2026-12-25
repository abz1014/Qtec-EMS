import { describe, expect, it } from "vitest";
import type { CalendarRule } from "./productionCalendar";
import {
  PERIOD_PRESETS,
  PRODUCTION_DAY_PRESETS,
  type PeriodCut,
  periodNeedsSubHourData,
  SITE_OFFSET_MS,
  bucketStarts,
  resolvePeriod,
  siteMidnight,
  siteParts,
  startsProductionDay,
  toSiteIso,
} from "./periods";

/** Epoch ms of a site-local (PKT) wall-clock time. */
const pkt = (y: number, m: number, d: number, h = 0, min = 0) =>
  Date.UTC(y, m - 1, d, h, min) - SITE_OFFSET_MS;
const iso = toSiteIso;

describe("existing presets are unchanged", () => {
  const now = pkt(2026, 12, 3, 21, 15);
  it("today over yesterday", () => {
    const r = resolvePeriod("today_over_yesterday", now);
    expect(iso(r.current.from)).toBe("2026-12-03T00:00:00+05:00");
    expect(iso(r.previous!.from)).toBe("2026-12-02T00:00:00+05:00");
    expect(r.grain).toBe("hour");
    expect(r.buckets).toHaveLength(24);
    expect(r.inProgressIndex).toBe(21);
  });
  it("last 30 days ends tomorrow 00:00 and has 30 day buckets", () => {
    const r = resolvePeriod("last_30d", now);
    expect(iso(r.current.from)).toBe("2026-11-04T00:00:00+05:00");
    expect(iso(r.current.to)).toBe("2026-12-04T00:00:00+05:00");
    expect(r.buckets).toHaveLength(30);
    expect(r.previous).toBeNull();
  });
});

describe("this_week_over_last is an alias of week_over_week", () => {
  it("gives identical ranges (weeks start Monday)", () => {
    const now = pkt(2026, 12, 3, 21, 15); // Thursday
    const a = resolvePeriod("week_over_week", now);
    const b = resolvePeriod("this_week_over_last", now);
    expect(iso(b.current.from)).toBe("2026-11-30T00:00:00+05:00");
    expect(b.current).toEqual(a.current);
    expect(b.previous).toEqual(a.previous);
    expect(b.grain).toBe("day");
    expect(b.label).toBe("This week over last week");
  });
});

describe("last_month", () => {
  it("covers the previous calendar month with day buckets and a month-before comparison", () => {
    const r = resolvePeriod("last_month", pkt(2026, 12, 3, 21, 15), "previous");
    expect(iso(r.current.from)).toBe("2026-11-01T00:00:00+05:00");
    expect(iso(r.current.to)).toBe("2026-12-01T00:00:00+05:00");
    expect(r.buckets).toHaveLength(30);
    expect(iso(r.previous!.from)).toBe("2026-10-01T00:00:00+05:00");
    expect(r.inProgressIndex).toBe(-1);
  });
  it("in January it is December of the previous year", () => {
    const r = resolvePeriod("last_month", pkt(2027, 1, 15, 12));
    expect(iso(r.current.from)).toBe("2026-12-01T00:00:00+05:00");
    expect(iso(r.current.to)).toBe("2027-01-01T00:00:00+05:00");
    expect(r.buckets).toHaveLength(31);
  });
  it("handles a leap February", () => {
    const r = resolvePeriod("last_month", pkt(2028, 3, 1, 0, 0));
    expect(iso(r.current.from)).toBe("2028-02-01T00:00:00+05:00");
    expect(r.buckets).toHaveLength(29);
  });
});

describe("month edges in PKT", () => {
  it("23:59 on the last day of the month is still that month", () => {
    const r = resolvePeriod("this_month", pkt(2026, 11, 30, 23, 59));
    expect(iso(r.current.from)).toBe("2026-11-01T00:00:00+05:00");
    expect(r.inProgressIndex).toBe(29);
  });
  it("00:00 on the 1st is the new month", () => {
    const r = resolvePeriod("this_month", pkt(2026, 12, 1, 0, 0));
    expect(iso(r.current.from)).toBe("2026-12-01T00:00:00+05:00");
    expect(r.inProgressIndex).toBe(0);
    expect(iso(r.current.to)).toBe("2027-01-01T00:00:00+05:00");
  });
  it("an instant that is still yesterday in UTC but already tomorrow in PKT uses the PKT date", () => {
    // 2026-12-31 20:00 UTC = 2027-01-01 01:00 PKT
    const now = Date.UTC(2026, 11, 31, 20, 0);
    expect(siteParts(now)).toMatchObject({ y: 2027, m: 0, d: 1 });
    const r = resolvePeriod("this_month", now);
    expect(iso(r.current.from)).toBe("2027-01-01T00:00:00+05:00");
    const y = resolvePeriod("this_year", now);
    expect(iso(y.current.from)).toBe("2027-01-01T00:00:00+05:00");
  });
});

describe("this_year", () => {
  it("is January to December with month buckets and last year as the previous range", () => {
    const r = resolvePeriod("this_year", pkt(2026, 12, 3, 21, 15), "previous");
    expect(r.grain).toBe("month");
    expect(iso(r.current.from)).toBe("2026-01-01T00:00:00+05:00");
    expect(iso(r.current.to)).toBe("2027-01-01T00:00:00+05:00");
    expect(r.buckets).toHaveLength(12);
    expect(r.buckets[0]).toBe(pkt(2026, 1, 1));
    expect(r.buckets[11]).toBe(pkt(2026, 12, 1));
    expect(r.inProgressIndex).toBe(11);
    expect(iso(r.previous!.from)).toBe("2025-01-01T00:00:00+05:00");
  });
  it("has no previous range unless asked", () => {
    expect(resolvePeriod("this_year", pkt(2026, 6, 1)).previous).toBeNull();
  });
});

describe("last_12m_over_prev", () => {
  it("is 12 rolling calendar months ending with the current month, over the 12 before", () => {
    const r = resolvePeriod("last_12m_over_prev", pkt(2026, 12, 3, 21, 15));
    expect(r.grain).toBe("month");
    expect(iso(r.current.from)).toBe("2026-01-01T00:00:00+05:00");
    expect(iso(r.current.to)).toBe("2027-01-01T00:00:00+05:00");
    expect(r.buckets).toHaveLength(12);
    expect(iso(r.previous!.from)).toBe("2025-01-01T00:00:00+05:00");
    expect(iso(r.previous!.to)).toBe("2026-01-01T00:00:00+05:00");
    expect(r.previous).not.toBeNull();
  });
  it("rolls across the year boundary", () => {
    const r = resolvePeriod("last_12m_over_prev", pkt(2026, 3, 15, 12));
    expect(iso(r.current.from)).toBe("2025-04-01T00:00:00+05:00");
    expect(iso(r.current.to)).toBe("2026-04-01T00:00:00+05:00");
    expect(iso(r.previous!.from)).toBe("2024-04-01T00:00:00+05:00");
    expect(r.inProgressIndex).toBe(11);
    expect(r.buckets.map((b) => siteParts(b).m)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 0, 1, 2]);
  });
});

describe("bucketStarts month grain", () => {
  it("returns calendar month starts inside [from, to)", () => {
    const b = bucketStarts(pkt(2026, 11, 1), pkt(2027, 2, 1), "month");
    expect(b.map(iso)).toEqual([
      "2026-11-01T00:00:00+05:00",
      "2026-12-01T00:00:00+05:00",
      "2027-01-01T00:00:00+05:00",
    ]);
  });
});

describe("every preset", () => {
  it.each(PERIOD_PRESETS)("%s resolves with ordered, contiguous buckets", (preset) => {
    const r = resolvePeriod(preset, pkt(2026, 12, 3, 21, 15), "previous");
    expect(r.current.to).toBeGreaterThan(r.current.from);
    expect(r.previous!.to).toBeGreaterThan(r.previous!.from);
    expect(r.buckets[0]).toBe(r.current.from);
    for (let i = 1; i < r.buckets.length; i++) expect(r.buckets[i]!).toBeGreaterThan(r.buckets[i - 1]!);
    expect(siteMidnight(2026, 11, 3)).toBe(pkt(2026, 12, 3));
  });
});

describe("presets cut on the production day (F-1b)", () => {
  const cutOf = (dayStart = "06:00", extra: CalendarRule[] = []): PeriodCut => ({
    rules: [
      {
        effectiveFrom: null,
        dayStart,
        shifts: [{ name: "A", start: dayStart, lengthMinutes: 1440 }],
      },
      ...extra,
    ],
    timeZone: "Asia/Karachi",
  });
  const cut = cutOf();

  it("without a cut nothing changes", () => {
    const now = pkt(2026, 12, 3, 3, 0);
    expect(resolvePeriod("today", now)).toEqual(
      resolvePeriod("today", now, "none", undefined),
    );
    const r = resolvePeriod("today", now);
    expect(iso(r.current.from)).toBe("2026-12-03T00:00:00+05:00");
    expect(r.cut).toBeNull();
  });

  it("today at 15:00 starts at 06:00 and ends at 06:00 tomorrow; yesterday is the day before", () => {
    const r = resolvePeriod("today", pkt(2026, 12, 3, 15, 0), "previous", cut);
    expect(iso(r.current.from)).toBe("2026-12-03T06:00:00+05:00");
    expect(iso(r.current.to)).toBe("2026-12-04T06:00:00+05:00");
    expect(iso(r.previous!.from)).toBe("2026-12-02T06:00:00+05:00");
    expect(r.buckets).toHaveLength(24);
    expect(r.inProgressIndex).toBe(9);
    expect(r.cut).toBe(cut);
    expect(periodNeedsSubHourData(cut, r.current.from, r.current.to)).toBe(false);
  });

  it("at 03:00 PKT today is still the production day that began yesterday at 06:00", () => {
    const now = pkt(2026, 12, 3, 3, 0);
    const today = resolvePeriod("today", now, "none", cut);
    expect(iso(today.current.from)).toBe("2026-12-02T06:00:00+05:00");
    expect(iso(today.current.to)).toBe("2026-12-03T06:00:00+05:00");
    expect(today.inProgressIndex).toBe(21);
    const y = resolvePeriod("yesterday", now, "none", cut);
    expect(iso(y.current.from)).toBe("2026-12-01T06:00:00+05:00");
    expect(iso(y.current.to)).toBe("2026-12-02T06:00:00+05:00");
    expect(y.inProgressIndex).toBe(-1);
  });

  it("at exactly 06:00 the new production day begins", () => {
    const r = resolvePeriod("today", pkt(2026, 12, 3, 6, 0), "none", cut);
    expect(iso(r.current.from)).toBe("2026-12-03T06:00:00+05:00");
    expect(r.inProgressIndex).toBe(0);
    const r2 = resolvePeriod("today", pkt(2026, 12, 3, 5, 59), "none", cut);
    expect(iso(r2.current.from)).toBe("2026-12-02T06:00:00+05:00");
  });

  it("today over yesterday compares two production days", () => {
    const r = resolvePeriod("today_over_yesterday", pkt(2026, 12, 3, 2, 0), "none", cut);
    expect(iso(r.current.from)).toBe("2026-12-02T06:00:00+05:00");
    expect(iso(r.previous!.from)).toBe("2026-12-01T06:00:00+05:00");
    expect(iso(r.previous!.to)).toBe("2026-12-02T06:00:00+05:00");
  });

  it("this week runs Monday 06:00 to next Monday 06:00 in production days", () => {
    // Thursday 3 Dec 2026, 21:15
    const r = resolvePeriod("this_week", pkt(2026, 12, 3, 21, 15), "previous", cut);
    expect(iso(r.current.from)).toBe("2026-11-30T06:00:00+05:00");
    expect(iso(r.current.to)).toBe("2026-12-07T06:00:00+05:00");
    expect(r.grain).toBe("day");
    expect(r.buckets).toHaveLength(7);
    expect(iso(r.buckets[0]!)).toBe("2026-11-30T06:00:00+05:00");
    expect(r.inProgressIndex).toBe(3);
    expect(iso(r.previous!.from)).toBe("2026-11-23T06:00:00+05:00");
  });

  it("Monday 03:00 still belongs to the week of the production day of Sunday", () => {
    const r = resolvePeriod("this_week", pkt(2026, 11, 30, 3, 0), "none", cut);
    expect(iso(r.current.from)).toBe("2026-11-23T06:00:00+05:00");
    expect(iso(r.current.to)).toBe("2026-11-30T06:00:00+05:00");
    expect(r.inProgressIndex).toBe(6);
  });

  it("this month is the production month: from the 1st at 06:00", () => {
    const r = resolvePeriod("this_month", pkt(2026, 12, 3, 21, 15), "previous", cut);
    expect(iso(r.current.from)).toBe("2026-12-01T06:00:00+05:00");
    expect(iso(r.current.to)).toBe("2027-01-01T06:00:00+05:00");
    expect(r.buckets).toHaveLength(31);
    expect(iso(r.previous!.from)).toBe("2026-11-01T06:00:00+05:00");
    expect(iso(r.previous!.to)).toBe("2026-12-01T06:00:00+05:00");
  });

  it("at 03:00 on the 1st the production month has not started yet", () => {
    const r = resolvePeriod("this_month", pkt(2026, 12, 1, 3, 0), "none", cut);
    expect(iso(r.current.from)).toBe("2026-11-01T06:00:00+05:00");
    expect(iso(r.current.to)).toBe("2026-12-01T06:00:00+05:00");
    expect(r.inProgressIndex).toBe(29);
  });

  it("last month is the previous production month, in step with this month", () => {
    const r = resolvePeriod("last_month", pkt(2026, 12, 3, 21, 15), "previous", cut);
    expect(iso(r.current.from)).toBe("2026-11-01T06:00:00+05:00");
    expect(iso(r.current.to)).toBe("2026-12-01T06:00:00+05:00");
    expect(iso(r.previous!.from)).toBe("2026-10-01T06:00:00+05:00");
    expect(r.buckets).toHaveLength(30);
    const t = resolvePeriod("this_month", pkt(2026, 12, 3, 21, 15), "none", cut);
    expect(r.current.to).toBe(t.current.from);
    const jan = resolvePeriod("last_month", pkt(2027, 1, 15, 12), "none", cut);
    expect(iso(jan.current.from)).toBe("2026-12-01T06:00:00+05:00");
  });

  it("without a calendar (reports) the rolling presets are as they were", () => {
    const now = pkt(2026, 12, 3, 3, 0);
    for (const p of ["last_24h", "last_7d", "last_30d", "this_year", "last_12m_over_prev"] as const)
      expect(resolvePeriod(p, now).cut).toBeNull();
    expect(iso(resolvePeriod("last_7d", now).current.from)).toBe("2026-11-27T00:00:00+05:00");
    expect(iso(resolvePeriod("this_year", now).current.from)).toBe("2026-01-01T00:00:00+05:00");
  });

  it("a 07:00 day start moves every cut", () => {
    const r = resolvePeriod("today", pkt(2026, 12, 3, 6, 30), "none", cutOf("07:00"));
    expect(iso(r.current.from)).toBe("2026-12-02T07:00:00+05:00");
    expect(iso(r.current.to)).toBe("2026-12-03T07:00:00+05:00");
  });

  it("a day start change on a date makes that day 25 hours and adds a bucket", () => {
    const c = cutOf("06:00", [
      {
        effectiveFrom: "2026-12-10",
        dayStart: "07:00",
        shifts: [{ name: "A", start: "07:00", lengthMinutes: 1440 }],
      },
    ]);
    const r = resolvePeriod("this_week", pkt(2026, 12, 9, 12, 0), "none", c);
    // week of Mon 7 Dec: Thu 10 Dec starts at 07:00, so 9 Dec is 25 h long
    expect(iso(r.current.from)).toBe("2026-12-07T06:00:00+05:00");
    expect(iso(r.current.to)).toBe("2026-12-14T07:00:00+05:00");
    expect(r.buckets).toHaveLength(7);
    expect(iso(r.buckets[3]!)).toBe("2026-12-10T07:00:00+05:00");
    const day = resolvePeriod("yesterday", pkt(2026, 12, 10, 12, 0), "none", c);
    expect(day.current.to - day.current.from).toBe(25 * 3_600_000);
    expect(day.buckets).toHaveLength(25);
  });

  it("a half-hour day start is flagged: no figure instead of an approximation", () => {
    const r = resolvePeriod("today", pkt(2026, 12, 3, 12, 0), "none", cutOf("06:30"));
    expect(iso(r.current.from)).toBe("2026-12-03T06:30:00+05:00");
    expect(periodNeedsSubHourData(cutOf("06:30"), r.current.from, r.current.to)).toBe(true);
    expect(periodNeedsSubHourData(cutOf("06:30"), r.current.from, r.current.to)).toBe(true);
    expect(periodNeedsSubHourData(cut, r.current.from, r.current.to)).toBe(false);
  });

  it("every production preset resolves with a calendar at any hour of the day", () => {
    for (let h = 0; h < 24; h++)
      for (const p of PRODUCTION_DAY_PRESETS.filter((x) => x !== "yesterday" && x !== "last_month")) {
        const r = resolvePeriod(p, pkt(2026, 12, 3, h, 30), "none", cut);
        expect(r.current.from).toBeLessThan(r.current.to);
        expect(r.now >= r.current.from && r.now < r.current.to).toBe(true);
        expect(r.inProgressIndex).toBeGreaterThanOrEqual(0);
      }
  });
});

describe("sub-hour and production-day guards (F-1b)", () => {
  const rule = (
    effectiveFrom: string | null,
    dayStart: string,
    shifts: { name: string; start: string; lengthMinutes: number }[],
  ): CalendarRule => ({ effectiveFrom, dayStart, shifts });
  const day = (start: string) => [{ name: "A", start, lengthMinutes: 1440 }];
  const tz = "Asia/Karachi";

  it("a shift that starts on a half hour blocks the whole day, a day start on the hour does not", () => {
    const c: PeriodCut = {
      rules: [
        rule(null, "06:00", [
          { name: "A", start: "06:00", lengthMinutes: 510 },
          { name: "B", start: "14:30", lengthMinutes: 930 },
        ]),
      ],
      timeZone: tz,
    };
    expect(periodNeedsSubHourData(c, pkt(2026, 12, 3, 6), pkt(2026, 12, 4, 6))).toBe(true);
    const whole: PeriodCut = { rules: [rule(null, "06:00", day("06:00"))], timeZone: tz };
    expect(periodNeedsSubHourData(whole, pkt(2026, 12, 3, 6), pkt(2026, 12, 4, 6))).toBe(false);
  });

  it("the end of a day counts: the day before a change to 06:30 needs minutes, earlier days do not", () => {
    const c: PeriodCut = {
      rules: [rule(null, "06:00", day("06:00")), rule("2026-12-10", "06:30", day("06:30"))],
      timeZone: tz,
    };
    // 8 Dec 06:00 to 9 Dec 06:00 are whole-hour days
    expect(periodNeedsSubHourData(c, pkt(2026, 12, 8, 6), pkt(2026, 12, 9, 6))).toBe(false);
    // the day of 9 Dec ends at 06:30 on 10 Dec
    expect(periodNeedsSubHourData(c, pkt(2026, 12, 9, 6), pkt(2026, 12, 10, 6))).toBe(true);
    // and every day after
    expect(periodNeedsSubHourData(c, pkt(2026, 12, 11, 7), pkt(2026, 12, 12, 6))).toBe(true);
  });

  it("a range that spans a change is flagged, a range wholly before it is not", () => {
    const c: PeriodCut = {
      rules: [rule(null, "06:00", day("06:00")), rule("2026-12-20", "06:30", day("06:30"))],
      timeZone: tz,
    };
    const before = resolvePeriod("this_week", pkt(2026, 12, 9, 12), "none", c);
    expect(periodNeedsSubHourData(c, before.current.from, before.current.to)).toBe(false);
    const across = resolvePeriod("this_month", pkt(2026, 12, 22, 12), "none", c);
    expect(periodNeedsSubHourData(c, across.current.from, across.current.to)).toBe(true);
  });

  it("startsProductionDay is true on a production day start, false in between and at site midnight", () => {
    const c: PeriodCut = { rules: [rule(null, "06:00", day("06:00"))], timeZone: tz };
    expect(startsProductionDay(c, pkt(2026, 12, 3, 6))).toBe(true);
    expect(startsProductionDay(c, pkt(2026, 12, 3, 7))).toBe(false);
    expect(startsProductionDay(c, pkt(2026, 12, 3, 0))).toBe(false);
    expect(startsProductionDay(c, Number.NaN)).toBe(false);
    // a site whose day starts at midnight has nothing to cut: midnight is not a production-day cut
    const midnight: PeriodCut = { rules: [rule(null, "00:00", day("00:00"))], timeZone: tz };
    expect(startsProductionDay(midnight, pkt(2026, 12, 3, 0))).toBe(false);
    // a half-hour day start still starts a production day
    const half: PeriodCut = { rules: [rule(null, "06:30", day("06:30"))], timeZone: tz };
    expect(startsProductionDay(half, pkt(2026, 12, 3, 6, 30))).toBe(true);
  });
});
