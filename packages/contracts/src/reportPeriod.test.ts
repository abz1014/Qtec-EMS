import { ReportParamsSchema } from "./reports";
import { REPORT_PRODUCTION_MAX_DAYS } from "./reportPeriod";
import { describe, expect, it } from "vitest";
import { DEFAULT_CALENDAR_RULE } from "./productionCalendar";
import { SITE_OFFSET_MS } from "./periods";
import {
  REPORT_MIDNIGHT_TEMPLATES,
  reportMidnightNote,
  reportBucketStarts,
  reportPeriodWindow,
  reportRangeText,
  reportRawRange,
  reportUsesProductionDay,
} from "./reportPeriod";
import { estimateReportRows } from "./reports";

const pkt = (m: number, d: number, h = 0) => Date.UTC(2026, m - 1, d, h) - SITE_OFFSET_MS;
const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: "Asia/Karachi" };
// Thu 3 Dec 2026 21:16 PKT
const now = pkt(12, 3, 21) + 16 * 60_000;
const p = (over: Record<string, unknown> = {}) =>
  ({ template: "energy_usage", period: "this_week", ...over }) as Parameters<typeof reportPeriodWindow>[0];

describe("reportRangeText", () => {
  it("keeps the date form between site midnights", () => {
    expect(reportRangeText(pkt(12, 3), pkt(12, 4))).toBe("03 Dec 2026");
    expect(reportRangeText(pkt(11, 4), pkt(12, 4))).toBe("04 Nov 2026 to 03 Dec 2026");
  });
  it("shows the times of a range cut on the production day", () => {
    expect(reportRangeText(pkt(12, 1, 6), pkt(12, 8, 6))).toBe("01 Dec 2026 06:00 to 08 Dec 2026 06:00");
    expect(reportRangeText(pkt(12, 3, 6), pkt(12, 4, 6))).toBe("03 Dec 2026 06:00 to 04 Dec 2026 06:00");
  });
});

describe("reportPeriodWindow", () => {
  it("cuts the week from Monday at the day start and stops at the end of the running day", () => {
    const w = reportPeriodWindow(p(), now, cut);
    expect([w.from, w.to]).toEqual([pkt(11, 30, 6), pkt(12, 4, 6)]);
    expect(w.production).toBe(cut);
  });
  it("is the midnight window without a calendar", () => {
    const w = reportPeriodWindow(p(), now);
    expect([w.from, w.to]).toEqual([pkt(11, 30), pkt(12, 4)]);
    expect(w.production).toBeNull();
  });
  it("a custom range from a production day start is a production window; from a midnight it is not", () => {
    const a = reportPeriodWindow(p({ period: "custom", from: "2026-12-01T06:00:00+05:00", to: "2026-12-03T06:00:00+05:00" }), now, cut);
    expect(a.production).toBe(cut);
    expect([a.from, a.to]).toEqual([pkt(12, 1, 6), pkt(12, 3, 6)]);
    const b = reportPeriodWindow(p({ period: "custom", from: "2026-12-01T00:00:00+05:00", to: "2026-12-03T00:00:00+05:00" }), now, cut);
    expect(b.production).toBeNull();
    expect([b.from, b.to]).toEqual([pkt(12, 1), pkt(12, 3)]);
  });
  it("leaves the Demand report on midnight", () => {
    expect(REPORT_MIDNIGHT_TEMPLATES).toEqual(["demand_mdi"]);
    expect(reportUsesProductionDay("demand_mdi")).toBe(false);
    expect(reportUsesProductionDay("energy_usage")).toBe(true);
    const w = reportPeriodWindow(p({ template: "demand_mdi", period: "this_month" }), now, cut);
    expect(w.from).toBe(pkt(12, 1));
  });
  it("cuts at midnight, flagged, a production window over 62 days", () => {
    const w = reportPeriodWindow(p({ period: "custom", from: "2026-09-01T06:00:00+05:00", to: "2026-12-01T06:00:00+05:00" }), now, cut);
    expect(w.production).toBeNull();
    expect(w.tooLongForProduction).toBe(true);
  });
  it("gives NaN for a custom range without dates", () => {
    expect(Number.isNaN(reportRawRange(p({ period: "custom" }), now, cut).from)).toBe(true);
  });
});

describe("reportBucketStarts", () => {
  it("daily buckets are production days, labelled by the day they start on", () => {
    const { first, starts } = reportBucketStarts(pkt(12, 1, 6), pkt(12, 4, 6), "day", cut);
    expect(first).toBe(pkt(12, 1, 6));
    expect(starts).toEqual([pkt(12, 1, 6), pkt(12, 2, 6), pkt(12, 3, 6)]);
  });
  it("monthly buckets are production months, hourly buckets are unchanged", () => {
    expect(reportBucketStarts(pkt(12, 1, 6), pkt(12, 4, 6), "month", cut).starts).toEqual([pkt(12, 1, 6)]);
    expect(reportBucketStarts(pkt(12, 3, 6), pkt(12, 3, 9), "hour", cut).starts).toEqual([pkt(12, 3, 6), pkt(12, 3, 7), pkt(12, 3, 8)]);
  });
  it("without a production cut it is the midnight axis, the first bucket holding `from`", () => {
    const { first, starts } = reportBucketStarts(pkt(12, 1, 6), pkt(12, 3), "day", null);
    expect(first).toBe(pkt(12, 1));
    expect(starts).toEqual([pkt(12, 1), pkt(12, 2)]);
  });
});

describe("estimateReportRows on the production day", () => {
  it("counts production days of a preset when given the calendar", () => {
    const base: Parameters<typeof estimateReportRows>[0] = { period: "last_month", rollup: "day", sources: [] };
    expect(estimateReportRows(base, { now, cut })).toBe(30);
    expect(estimateReportRows(base, { now })).toBe(30);
    expect(estimateReportRows({ ...base, period: "this_month" }, { now, cut })).toBe(31);
  });
});

describe("last week (owner answer 6)", () => {
  const p = { period: "last_week", template: "energy_usage" } as const;
  const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: "Asia/Karachi" };
  const at = (s: string) => Date.parse(s);

  it("is the previous Monday 06:00 to this Monday 06:00", () => {
    const w = reportPeriodWindow(p, at("2026-12-09T10:00:00+05:00"), cut);
    expect([w.from, w.to]).toEqual([at("2026-11-30T06:00:00+05:00"), at("2026-12-07T06:00:00+05:00")]);
    expect(w.production).toBe(cut);
  });

  it("on Monday before the day start the running week is still the old one", () => {
    const w = reportPeriodWindow(p, at("2026-12-07T03:00:00+05:00"), cut);
    expect([w.from, w.to]).toEqual([at("2026-11-23T06:00:00+05:00"), at("2026-11-30T06:00:00+05:00")]);
  });

  it("is Monday to Monday at midnight without a calendar, and for the Demand report", () => {
    const now = at("2026-12-09T10:00:00+05:00");
    const midnight = [at("2026-11-30T00:00:00+05:00"), at("2026-12-07T00:00:00+05:00")];
    for (const w of [reportPeriodWindow(p, now), reportPeriodWindow({ ...p, template: "demand_mdi" }, now, cut)])
      expect([w.from, w.to]).toEqual(midnight);
  });

  it("is accepted as a report period", () => {
    expect(ReportParamsSchema.safeParse({ template: "energy_usage", period: "last_week" }).success).toBe(true);
  });
});

describe("the 62-day limit of a production-day window", () => {
  const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: "Asia/Karachi" };
  const from = Date.parse("2026-09-01T06:00:00+05:00");
  const window = (to: number) =>
    reportPeriodWindow(
      { period: "custom", template: "energy_usage", from: new Date(from).toISOString(), to: new Date(to).toISOString() },
      Date.parse("2026-12-09T10:00:00+05:00"),
      cut,
    );

  it("keeps exactly 62 days on the production day", () => {
    const w = window(from + REPORT_PRODUCTION_MAX_DAYS * 86_400_000);
    expect(REPORT_PRODUCTION_MAX_DAYS).toBe(62);
    expect(w.production).toBe(cut);
    expect(w.tooLongForProduction).toBe(false);
  });

  it("cuts one hour more than 62 days at midnight", () => {
    const w = window(from + 62 * 86_400_000 + 3_600_000);
    expect(w.production).toBeNull();
    expect(w.tooLongForProduction).toBe(true);
  });
});

describe("reports and the screens (F-1d)", () => {
  it("the report week stays Monday when the site's week starts on another day", () => {
    for (const weekStartDay of [1, 3, 6, 7]) {
      const c = { ...cut, weekStartDay };
      expect(reportRawRange(p(), now, c).from).toBe(pkt(11, 30, 6));
      expect(reportRawRange(p({ period: "last_week" }), now, c).from).toBe(pkt(11, 23, 6));
    }
  });

  it.each([
    ["today_over_yesterday", pkt(12, 3, 6)],
    ["week_over_week", pkt(11, 30, 6)],
    ["this_week_over_last", pkt(11, 30, 6)],
  ])("%s follows the production day, as its screen does", (period, from) => {
    expect(reportRawRange(p({ period }), now, cut).from).toBe(from);
  });

  const NOTE =
    "Days in this report run from midnight to midnight. Dashboards count days from 06:00, so totals can differ a little.";

  it.each(["last_7d", "last_30d", "this_year"])("%s says its days run from midnight", (preset) => {
    const w = reportPeriodWindow(p({ period: preset }), now, cut);
    expect(reportMidnightNote(preset, w.from, w.to, cut, now)).toBe(NOTE);
  });

  it("a custom range of dates says it too; a production-day range and other presets do not", () => {
    expect(reportMidnightNote("custom", pkt(12, 1), pkt(12, 3), cut, now)).toBe(NOTE);
    expect(reportMidnightNote("custom", pkt(12, 1, 6), pkt(12, 3, 6), cut, now)).toBeNull();
    expect(reportMidnightNote("this_week", pkt(11, 30), pkt(12, 4), cut, now)).toBeNull();
  });

  it("there is no line on a site whose day starts at 00:00", () => {
    const flat = {
      rules: [
        {
          effectiveFrom: null,
          dayStart: "00:00",
          shifts: [{ name: "A", start: "00:00", lengthMinutes: 1440 }],
        },
      ],
      timeZone: "Asia/Karachi",
    };
    expect(reportMidnightNote("last_30d", pkt(11, 4), pkt(12, 4), flat, now)).toBeNull();
  });
});
