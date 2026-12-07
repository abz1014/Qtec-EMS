import { describe, expect, it } from "vitest";
import {
  ALARM_TREND_PAD_MS,
  TREND_MAX_SERIES,
  TrendDocSchema,
  alarmTrendWindow,
  parseTrendSeriesParam,
} from "./trend";

const series = { source: { kind: "device", id: "d1" }, tagKey: "p_total" };
const doc = { schemaVersion: 1, series: [series] };

describe("TrendDoc", () => {
  it("applies defaults", () => {
    const d = TrendDocSchema.parse(doc);
    expect(d.series[0]).toMatchObject({ axis: "left", style: "line" });
    expect(d).toMatchObject({ period: "last_24h", compare: "none", live: false, showQuality: false, yAxes: {} });
  });
  it("accepts node sources, bands and steps", () => {
    const r = TrendDocSchema.safeParse({
      ...doc,
      series: [{ ...series, style: "line+band", axis: "right", label: "Load" }, { source: { kind: "node", id: "site" }, tagKey: "v_ln_avg", style: "step" }],
    });
    expect(r.success).toBe(true);
  });
  it("limits the series count and rejects bad input", () => {
    expect(TrendDocSchema.safeParse({ ...doc, series: [] }).success).toBe(false);
    expect(TrendDocSchema.safeParse({ ...doc, series: Array(TREND_MAX_SERIES + 1).fill(series) }).success).toBe(false);
    expect(TrendDocSchema.safeParse({ ...doc, series: Array(TREND_MAX_SERIES).fill(series) }).success).toBe(true);
    expect(TrendDocSchema.safeParse({ ...doc, schemaVersion: 2 }).success).toBe(false);
    expect(TrendDocSchema.safeParse({ ...doc, series: [{ ...series, style: "bar" }] }).success).toBe(false);
    expect(TrendDocSchema.safeParse({ ...doc, series: [{ ...series, source: { kind: "x", id: "a" } }] }).success).toBe(false);
  });
});

describe("series query param", () => {
  it("parses dev:/node:/bare ids with an optional axis", () => {
    expect(parseTrendSeriesParam("d1:p_total,node:site:v_ln_avg:right,dev:d2:i_a:left")).toEqual([
      { source: { kind: "device", id: "d1" }, tagKey: "p_total", axis: "left" },
      { source: { kind: "node", id: "site" }, tagKey: "v_ln_avg", axis: "right" },
      { source: { kind: "device", id: "d2" }, tagKey: "i_a", axis: "left" },
    ]);
  });
  it("rejects malformed and oversized lists", () => {
    expect(parseTrendSeriesParam("")).toBeNull();
    expect(parseTrendSeriesParam("d1")).toBeNull();
    expect(parseTrendSeriesParam("d1:p:up")).toBeNull();
    expect(parseTrendSeriesParam(Array(13).fill("d1:p").join(","))).toBeNull();
  });
});

describe("alarm window", () => {
  it("is 30 min before pickup to 30 min after clear", () => {
    const w = alarmTrendWindow(1_000_000_000, 1_000_600_000, 2_000_000_000);
    expect(w).toEqual({ from: 1_000_000_000 - ALARM_TREND_PAD_MS, to: 1_000_600_000 + ALARM_TREND_PAD_MS });
  });
  it("ends at now while the alarm is active", () => {
    expect(alarmTrendWindow(1_000_000_000, null, 1_000_900_000).to).toBe(1_000_900_000);
  });
});

describe("TrendDoc custom window", () => {
  const w = { from: "2026-12-01T00:00:00+05:00", to: "2026-12-02T00:00:00+05:00" };
  it("accepts period window with a valid window", () => {
    expect(TrendDocSchema.safeParse({ ...doc, period: "window", window: w }).success).toBe(true);
    expect(TrendDocSchema.safeParse({ ...doc, period: "today", window: w }).success).toBe(true);
  });
  it("rejects unknown keys (an alarm view is not a trend)", () => {
    expect(TrendDocSchema.safeParse({ ...doc, foo: 1 }).success).toBe(false);
    expect(TrendDocSchema.safeParse({ schemaVersion: 1, view: "active" }).success).toBe(false);
  });
  it("requires window when period is window", () => {
    const r = TrendDocSchema.safeParse({ ...doc, period: "window" });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(["window"]);
  });
  it("rejects from >= to, non-ISO values and unknown periods", () => {
    expect(TrendDocSchema.safeParse({ ...doc, period: "window", window: { from: w.to, to: w.from } }).success).toBe(false);
    expect(TrendDocSchema.safeParse({ ...doc, period: "window", window: { from: w.from, to: w.from } }).success).toBe(false);
    expect(TrendDocSchema.safeParse({ ...doc, period: "window", window: { from: "yesterday", to: w.to } }).success).toBe(false);
    expect(TrendDocSchema.safeParse({ ...doc, period: "fortnight" }).success).toBe(false);
  });
});
