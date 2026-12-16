import { describe, expect, it } from "vitest";
import {
  GADGET_TYPES,
  LEGACY_GADGET_TYPES,
  REDESIGN_GADGET_TYPES,
  safeParseDashboardDoc,
} from "./dashboard";
import {
  GADGET_META,
  REDESIGN_GADGET_OPTIONS,
  PeriodCompareOptionsSchema,
  HeatmapOptionsSchema,
  AlarmSummaryOptionsSchema,
  QuantityTrendOptionsSchema,
  CostTotalOptionsSchema,
  defaultPeriodFor,
  isRedesignGadgetType,
} from "./gadgets";

const gadget = { id: "g1", type: "kpi", title: "T", span: 6 };
const doc = { id: "d", name: "D", schemaVersion: 1, gadgets: [gadget] };

describe("gadget types", () => {
  it("keeps the 13 existing types first and adds the redesign types", () => {
    expect(LEGACY_GADGET_TYPES).toHaveLength(13);
    expect(GADGET_TYPES.slice(0, 13)).toEqual([...LEGACY_GADGET_TYPES]);
    for (const t of [
      "cost_breakdown", "cost_total", "weather", "itic_scatter", "energy_pf_combo", "ranking_by_day",
      "quantity_trend", "balance_by_area", "sankey", "alarm_summary", "pf_gauge", "co2_trend", "normalised_kpi",
    ])
      expect(REDESIGN_GADGET_TYPES).toContain(t);
    expect(new Set(GADGET_TYPES).size).toBe(GADGET_TYPES.length);
    expect(isRedesignGadgetType("sankey")).toBe(true);
    expect(isRedesignGadgetType("kpi")).toBe(false);
  });
  it("every type is accepted by the doc schema and has metadata", () => {
    for (const type of GADGET_TYPES) {
      expect(safeParseDashboardDoc({ ...doc, gadgets: [{ ...gadget, type }] }).success, type).toBe(true);
      expect(GADGET_META[type], type).toBeDefined();
      expect(GADGET_META[type].source.length, type).toBeGreaterThan(0);
      expect(GADGET_META[type].description.trim().length, type).toBeGreaterThan(0);
    }
  });
  it("every period list holds only known presets and no duplicates", () => {
    for (const t of GADGET_TYPES) {
      const p = GADGET_META[t].periods;
      expect(new Set(p).size).toBe(p.length);
      const r = safeParseDashboardDoc({ ...doc, gadgets: [{ ...gadget, type: t, period: defaultPeriodFor(t) ?? "today", periods: [...p] }] });
      expect(r.success, t).toBe(true);
    }
  });
  it("cost gadgets need a tariff; the weather gadget has no period list and no preview badge", () => {
    expect(GADGET_META.cost_breakdown.needsTariff).toBe(true);
    expect(GADGET_META.cost_total.needsTariff).toBe(true);
    expect(GADGET_META.weather.previewBadge).toBeUndefined();
    expect(GADGET_META.weather.periods).toEqual([]);
  });
});

describe("new gadget fields", () => {
  it("accept periods, cell, trendId, badge, subtitle and a grid layout", () => {
    const r = safeParseDashboardDoc({
      ...doc,
      layout: { cols: 3, rows: 2, minRow: 250, gap: 8 },
      gadgets: [
        { ...gadget, type: "cost_breakdown", period: "last_30d", periods: ["last_30d", "this_month"], cell: { w: 2 }, trendId: "energy-meter", badge: "Preview - needs tariff setup" },
      ],
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.gadgets[0]?.cell).toEqual({ w: 2, h: 1 });
  });
  it("reject a period that is not in the gadget's list", () => {
    const r = safeParseDashboardDoc({ ...doc, gadgets: [{ ...gadget, period: "today", periods: ["last_30d"] }] });
    expect(r.success).toBe(false);
  });
  it("old documents (none of the new fields) still parse and round-trip", () => {
    const parsed = safeParseDashboardDoc(doc);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.layout).toBeUndefined();
      expect(parsed.data.gadgets[0]?.periods).toBeUndefined();
    }
  });
  it("accept the new period presets", () => {
    for (const period of ["this_year", "last_month", "last_12m_over_prev", "this_week_over_last"])
      expect(safeParseDashboardDoc({ ...doc, gadgets: [{ ...gadget, period }] }).success, period).toBe(true);
  });
});

describe("options schemas", () => {
  it("every redesign type has a schema whose empty input parses", () => {
    for (const t of REDESIGN_GADGET_TYPES) {
      const s = REDESIGN_GADGET_OPTIONS[t];
      expect(s, t).toBeDefined();
      expect(s!.safeParse({}).success, t).toBe(true);
    }
  });
  it("validate their enums", () => {
    expect(QuantityTrendOptionsSchema.parse({}).quantity).toBe("v_unbalance");
    expect(QuantityTrendOptionsSchema.safeParse({ quantity: "thd" }).success).toBe(true);
    expect(QuantityTrendOptionsSchema.safeParse({ quantity: "x" }).success).toBe(false);
    expect(CostTotalOptionsSchema.safeParse({ view: "by_area" }).success).toBe(true);
    expect(CostTotalOptionsSchema.safeParse({ view: "pie" }).success).toBe(false);
    expect(PeriodCompareOptionsSchema.parse({}).quantity).toBe("kwh");
    expect(PeriodCompareOptionsSchema.safeParse({ quantity: "kvarh" }).success).toBe(true);
    expect(PeriodCompareOptionsSchema.safeParse({ quantity: "kvah" }).success).toBe(false);
    expect(HeatmapOptionsSchema.parse({}).view).toBe("energy");
    expect(HeatmapOptionsSchema.safeParse({ view: "by_area" }).success).toBe(true);
    expect(HeatmapOptionsSchema.safeParse({ view: "monthly" }).success).toBe(false);
    expect(AlarmSummaryOptionsSchema.parse({}).scope).toBe("all");
    expect(AlarmSummaryOptionsSchema.safeParse({ scope: "comm" }).success).toBe(true);
  });
});
