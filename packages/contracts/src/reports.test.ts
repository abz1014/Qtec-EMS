import { describe, expect, it } from "vitest";
import { EnergyUsageReportDocSchema, ServerReportDocSchema } from "./report";
import {
  REPORT_HOURLY_NOTICE,
  REPORT_MAX_RUN_ROWS,
  REPORT_TEMPLATE_IDS,
  ReportModelSchema,
  ReportParamsBaseSchema,
  ReportParamsSchema,
  estimateReportRows,
  reportRollup,
} from "./reports";

const DAY = 24 * 3_600_000;
const iso = (d: string) => `${d}T00:00:00+05:00`;

describe("ReportParamsSchema custom range and rollup", () => {
  const base = { template: "energy_usage", period: "custom" } as const;
  it("still parses the old shape (no siteId, no rollup)", () => {
    const p = ReportParamsSchema.parse({ template: "energy_usage", period: "last_month" });
    expect(p.rollup).toBe("day");
    expect(p.siteId).toBeUndefined();
  });
  it("accepts a custom range with an exclusive end", () => {
    expect(ReportParamsSchema.safeParse({ ...base, siteId: "s1", from: iso("2026-11-01"), to: iso("2026-12-01") }).success).toBe(true);
  });
  it("rejects a custom range without dates, with the end before the start, or over 366 days", () => {
    expect(ReportParamsSchema.safeParse(base).success).toBe(false);
    expect(ReportParamsSchema.safeParse({ ...base, from: iso("2026-11-01") }).success).toBe(false);
    expect(ReportParamsSchema.safeParse({ ...base, from: iso("2026-12-01"), to: iso("2026-11-01") }).success).toBe(false);
    expect(ReportParamsSchema.safeParse({ ...base, from: iso("2026-12-01"), to: iso("2026-12-01") }).success).toBe(false);
    expect(ReportParamsSchema.safeParse({ ...base, from: iso("2025-12-01"), to: iso("2026-12-03") }).success).toBe(false);
    expect(ReportParamsSchema.safeParse({ ...base, from: "not a date....", to: iso("2026-12-01") }).success).toBe(false);
  });
  it("requires an explicit offset on from and to", () => {
    const ok = (from: string, to: string) => ReportParamsSchema.safeParse({ ...base, from, to }).success;
    expect(ok("2026-11-01T00:00:00+05:00", "2026-12-01T00:00:00Z")).toBe(true);
    expect(ok("2026-11-01T00:00:00-03:30", "2026-12-01T00:00:00+05:00")).toBe(true);
    expect(ok("2026-11-01T00:00:00", "2026-12-01T00:00:00+05:00")).toBe(false);
    expect(ok("2026-11-01", "2026-12-01T00:00:00+05:00")).toBe(false);
    expect(ok("2026-11-01T00:00:00+05:00", "2026-12-01T00:00:00+0500")).toBe(false);
  });
  it("exposes an unrefined base schema", () => {
    expect(ReportParamsBaseSchema.partial().safeParse({}).success).toBe(true);
    expect(ReportParamsBaseSchema.pick({ template: true }).safeParse({ template: "co2" }).success).toBe(true);
  });
  it("accepts exactly 366 days", () => {
    expect(ReportParamsSchema.safeParse({ ...base, from: iso("2026-01-01"), to: iso("2027-01-02") }).success).toBe(true);
  });
  it("rejects an unknown rollup", () => {
    expect(ReportParamsSchema.safeParse({ template: "co2", period: "today", rollup: "week" }).success).toBe(false);
  });
});

describe("reportRollup", () => {
  const a = Date.parse(iso("2026-12-01"));
  it("keeps hourly up to 7 days", () => {
    expect(reportRollup(a, a + 7 * DAY, "hour")).toEqual({ rollup: "hour", notice: null });
  });
  it("falls back to Daily over 7 days, with the notice", () => {
    expect(reportRollup(a, a + 8 * DAY, "hour")).toEqual({ rollup: "day", notice: REPORT_HOURLY_NOTICE });
    expect(REPORT_HOURLY_NOTICE).toBe("Hourly rollup is limited to 7 days, so this report uses Daily.");
    expect(reportRollup(iso("2026-12-01"), iso("2026-12-20"), "hour").rollup).toBe("day");
  });
  it("leaves day and month alone", () => {
    expect(reportRollup(a, a + 90 * DAY, "month")).toEqual({ rollup: "month", notice: null });
    expect(reportRollup(a, a + 90 * DAY, "day")).toEqual({ rollup: "day", notice: null });
  });
});

describe("estimateReportRows", () => {
  const sources = Array.from({ length: 200 }, (_, i) => ({ kind: "device" as const, id: `d${i}` }));
  it("is 33 600 for hourly, 7 days, 200 sources, over the cap", () => {
    const n = estimateReportRows({ period: "custom", from: iso("2026-12-01"), to: iso("2026-12-08"), rollup: "hour", sources });
    expect(n).toBe(33_600);
    expect(n).toBeGreaterThan(REPORT_MAX_RUN_ROWS);
  });
  it("counts buckets only without a per-source table, and an empty list as one source", () => {
    const p = { period: "custom", from: iso("2026-12-01"), to: iso("2026-12-08"), rollup: "day", sources } as const;
    expect(estimateReportRows(p, { perSource: false })).toBe(7);
    expect(estimateReportRows({ ...p, sources: [] })).toBe(7);
  });
  it("applies the hourly fallback and resolves presets against now", () => {
    expect(estimateReportRows({ period: "custom", from: iso("2026-11-01"), to: iso("2026-12-01"), rollup: "hour", sources: [] })).toBe(30);
    expect(estimateReportRows({ period: "last_month", rollup: "day", sources: [] }, { now: Date.parse("2026-12-09T12:00:00+05:00") })).toBe(30);
  });
});

const meta = { siteName: "Plant 1", sourcesText: "Site total", periodText: "04 Nov 2026 to 03 Dec 2026", rollupText: "Daily" };
const head = { subtitle: "Plant 1 | Daily", generatedAt: "2026-12-09T10:00:00+05:00", generatedBy: "Ayesha", meta, notes: [] as string[], subTables: [] as never[] };
const dayCats = ["04 Nov", "05 Nov"];

// One model per mockup template (reports.js): the chart kind, KPI tiles and table shape each one uses.
const MODELS: Record<(typeof REPORT_TEMPLATE_IDS)[number], unknown> = {
  energy_usage: {
    ...head,
    title: "Energy Usage",
    kpis: [{ label: "Total energy", value: "12,345", unit: "kWh" }, { label: "Energy cost", value: "PKR 400,000", unit: "", note: "Partial" }],
    chart: { kind: "stackedBar", categories: dayCats, series: [{ name: "Line 1", data: [1, null], color: "#41934A" }], yName: "Energy (kWh)", legend: true },
    table: { headers: ["Period", "Line 1", "Total"], rows: [["04 Nov", 1, 1], ["05 Nov", null, null]], totalRow: ["Total", 1, 1] },
    subTables: [{ title: "Sources", headers: ["Source", "kWh", "Share %"], rows: [["Line 1", 1, 100]] }],
  },
  demand_mdi: {
    ...head,
    title: "Demand / MDI",
    kpis: [{ label: "Peak demand", value: "812", unit: "kW", note: "on 12 Nov 14:15" }],
    chart: { kind: "line", categories: dayCats, series: [{ name: "Demand", data: [700, 812] }], yName: "kW", unit: "kW", limit: { value: 900, label: "Contract MDI 900 kW" } },
    table: { headers: ["Period", "Peak kW"], rows: [["04 Nov", 700], ["05 Nov", 812]] },
  },
  power_factor: {
    ...head,
    title: "Power Factor",
    kpis: [{ label: "Average PF", value: "0.94", unit: "" }],
    chart: { kind: "line", categories: dayCats, series: [{ name: "PF", data: [0.93, null] }], yName: "PF", limit: { value: 0.95, label: "Target 0.95" } },
    table: { headers: ["Period", "PF", "Below target"], rows: [["04 Nov", 0.93, "Yes"]] },
  },
  data_health: {
    ...head,
    title: "Data Health",
    kpis: [{ label: "Meters online", value: "18 / 20", unit: "" }],
    chart: { kind: "hbar", categories: ["Line 1", "Line 2"], values: [99.5, 80], unit: "%" },
    table: { headers: ["Meter", "Completeness %", "Last seen"], rows: [["Line 1", 99.5, "09:00"]], shareCol: 1 },
    notes: ["Line 2 had a 6 h gap."],
  },
  alarm_summary: {
    ...head,
    title: "Alarm Summary",
    kpis: [{ label: "Alarms", value: "14", unit: "" }],
    chart: { kind: "bar", categories: ["High", "Medium", "Low"], series: [{ name: "Alarms", data: [3, 8, 3] }], yName: "Count" },
    table: { headers: ["Priority", "Count"], rows: [["High", 3]], totalRow: ["Total", 14] },
    subTables: [{ title: "Top rules", headers: ["Rule", "Count"], rows: [["Over current", 5]] }],
  },
  co2: {
    ...head,
    title: "CO2 Emissions",
    kpis: [{ label: "Emissions", value: "5.2", unit: "tCO2e" }],
    chart: { kind: "bar", categories: ["Nov", "Dec"], series: [{ name: "tCO2e", data: [2.4, 2.8] }], yName: "tCO2e" },
    table: { headers: ["Month", "kWh", "tCO2e"], rows: [["Nov", 5000, 2.4]], totalRow: ["Total", 5000, 2.4] },
  },
};

describe("ReportModelSchema", () => {
  for (const id of REPORT_TEMPLATE_IDS) {
    it(`parses a ${id} model`, () => {
      const r = ReportModelSchema.safeParse(MODELS[id]);
      expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
    });
  }
  it("still parses the first-cut flat shape's extra fields (columns, rows)", () => {
    expect(ReportModelSchema.safeParse({ ...(MODELS.co2 as object), columns: [{ key: "a", label: "A" }], rows: [[1]] }).success).toBe(true);
  });
  it("rejects a chart of an unknown kind", () => {
    expect(ReportModelSchema.safeParse({ ...(MODELS.co2 as object), chart: { kind: "pie", categories: [], values: [], unit: "" } }).success).toBe(false);
  });
});

describe("ServerReportDocSchema", () => {
  const doc = (template: string) => ({
    schemaVersion: 1,
    template,
    params: { template, period: "last_month" },
    model: MODELS[template as keyof typeof MODELS],
    generatedAt: "2026-12-09T10:00:00+05:00",
    generatedBy: "Ayesha",
  });
  it("parses saved runs of templates 2 to 6", () => {
    for (const t of REPORT_TEMPLATE_IDS.filter((x) => x !== "energy_usage"))
      expect(ServerReportDocSchema.safeParse(doc(t)).success, t).toBe(true);
  });
  it("is not for energy_usage", () => {
    expect(ServerReportDocSchema.safeParse(doc("energy_usage")).success).toBe(false);
  });
});

describe("EnergyUsageReportDocSchema cost", () => {
  const base = {
    schemaVersion: 1,
    template: "energy_usage",
    siteId: "s1",
    siteName: "Plant 1",
    tz: "Asia/Karachi",
    generatedAt: "2026-12-09T10:00:00+05:00",
    generatedBy: "Ayesha",
    period: { preset: "last_month", label: "Last month", from: iso("2026-11-01"), to: iso("2026-12-01") },
    rollup: "day",
    tagKey: "energy",
    unit: "kWh",
    includeQuality: false,
    sources: [{ id: "n1", label: "Line 1", mode: "total", meterCount: 1, total: 10, complete: true, partialBuckets: 0, gapBuckets: 0, resetBuckets: 0, missingBuckets: 0 }],
    buckets: [{ ts: iso("2026-11-01"), values: [10], flags: 0 }],
    notes: [],
  };
  it("parses without cost, and with cost", () => {
    expect(EnergyUsageReportDocSchema.safeParse(base).success).toBe(true);
    expect(EnergyUsageReportDocSchema.safeParse({ ...base, cost: { totalPkr: 1234.5, partial: false, computedAt: "2026-12-09T10:00:00+05:00" } }).success).toBe(true);
    expect(EnergyUsageReportDocSchema.safeParse({ ...base, cost: { totalPkr: null, partial: true, computedAt: "2026-12-09T10:00:00+05:00" } }).success).toBe(true);
  });
  it("rejects a malformed cost", () => {
    expect(EnergyUsageReportDocSchema.safeParse({ ...base, cost: { totalPkr: "x", partial: false, computedAt: "2026-12-09T10:00:00+05:00" } }).success).toBe(false);
  });
});
