import { describe, expect, it } from "vitest";
import { DEFAULT_CALENDAR_RULE } from "./productionCalendar";
import { SITE_OFFSET_MS } from "./periods";
import {
  REPORT_MIDNIGHT_TEMPLATES,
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
