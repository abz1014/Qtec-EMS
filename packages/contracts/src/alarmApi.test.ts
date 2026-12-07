import { describe, expect, it } from "vitest";
import {
  ALARM_CATEGORIES,
  AlarmListQuerySchema,
  AlarmRuleDocSchema,
  AlarmRulePatchSchema,
  BulkAckRequestSchema,
  defaultRuleCategory,
  RULE_DOC_TYPES,
} from "./alarmApi";

describe("AlarmListQuerySchema", () => {
  it("defaults and parses comma lists", () => {
    const q = AlarmListQuerySchema.parse({
      priority: "high,info",
      deviceId: "a,b",
    });
    expect(q).toMatchObject({
      view: "active",
      shelved: "exclude",
      limit: 25,
      priority: ["high", "info"],
      deviceId: ["a", "b"],
    });
  });
  it("rejects unknown values and odd page sizes", () => {
    expect(AlarmListQuerySchema.safeParse({ priority: "urgent" }).success).toBe(
      false,
    );
    expect(AlarmListQuerySchema.safeParse({ limit: "7" }).success).toBe(false);
    expect(AlarmListQuerySchema.safeParse({ limit: "50" }).success).toBe(true);
  });
});

describe("AlarmRuleDocSchema", () => {
  const threshold = {
    type: "threshold",
    name: "High voltage",
    priority: "high",
    tagKey: "v_an",
    levels: { hi: { setpoint: 250, priority: "high" } },
  };
  it("applies defaults", () => {
    const d = AlarmRuleDocSchema.parse(threshold);
    expect(d).toMatchObject({
      schemaVersion: 1,
      enabled: true,
      scope: { kind: "all" },
      delayOnS: 0,
      delayOffS: 0,
    });
  });
  it("is strict and needs a level", () => {
    expect(
      AlarmRuleDocSchema.safeParse({ ...threshold, extra: 1 }).success,
    ).toBe(false);
    expect(
      AlarmRuleDocSchema.safeParse({ ...threshold, levels: {} }).success,
    ).toBe(false);
    expect(
      AlarmRuleDocSchema.safeParse({
        ...threshold,
        deadband: { abs: 1, pct: 1 },
      }).success,
    ).toBe(false);
  });
  it("accepts every user rule type with its minimal document", () => {
    const base = { name: "r", priority: "low" };
    const docs = [
      threshold,
      {
        ...base,
        type: "rate_of_change",
        tagKey: "p_total",
        delta: 10,
        windowS: 5,
        direction: "rise",
      },
      { ...base, type: "stale", tagKey: "p_total", maxAgeS: 60 },
      { ...base, type: "comm_loss" },
    ];
    for (const d of docs)
      expect(AlarmRuleDocSchema.safeParse(d).success).toBe(true);
    expect(RULE_DOC_TYPES).toContain("derived_threshold");
  });
  it("gives each type a default category from the list", () => {
    for (const t of RULE_DOC_TYPES)
      expect(ALARM_CATEGORIES).toContain(defaultRuleCategory(t));
    expect(defaultRuleCategory("comm_loss")).toBe("system_health");
    expect(defaultRuleCategory("demand_mdi")).toBe("energy");
  });
});

describe("request schemas", () => {
  it("needs enabled or priority to patch a rule", () => {
    expect(AlarmRulePatchSchema.safeParse({}).success).toBe(false);
    expect(AlarmRulePatchSchema.safeParse({ priority: "info" }).success).toBe(
      true,
    );
    expect(AlarmRulePatchSchema.safeParse({ name: "x" }).success).toBe(false);
  });
  it("bounds the bulk ack list", () => {
    expect(BulkAckRequestSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(BulkAckRequestSchema.safeParse({ ids: ["a"] }).success).toBe(true);
    expect(
      BulkAckRequestSchema.safeParse({
        ids: Array.from({ length: 501 }, () => "a"),
      }).success,
    ).toBe(false);
  });
});

describe("demand rule source", () => {
  const base = {
    schemaVersion: 1,
    type: "demand_mdi",
    name: "MDI",
    priority: "high",
    scope: { kind: "all" },
  };
  it("is optional: a rule without it keeps meaning sum", () => {
    const r = AlarmRuleDocSchema.parse(base);
    expect((r as { source?: unknown }).source).toBeUndefined();
    expect(AlarmRuleDocSchema.parse({ ...base, source: { mode: "sum" } })).toMatchObject({
      source: { mode: "sum" },
    });
  });
  it("accepts a pinned meter and rejects malformed sources", () => {
    expect(
      AlarmRuleDocSchema.parse({ ...base, source: { mode: "meter", deviceId: "d-1" } }),
    ).toMatchObject({ source: { mode: "meter", deviceId: "d-1" } });
    for (const source of [
      { mode: "meter" },
      { mode: "meter", deviceId: "" },
      { mode: "sum", deviceId: "d-1" },
      { mode: "avg" },
    ]) {
      expect(AlarmRuleDocSchema.safeParse({ ...base, source }).success).toBe(false);
    }
  });
  it("is only valid on demand_mdi documents", () => {
    const threshold = {
      schemaVersion: 1,
      type: "threshold",
      name: "T",
      priority: "high",
      scope: { kind: "all" },
      tagKey: "v_an",
      levels: { hi: { setpoint: 250, priority: "high" } },
      source: { mode: "sum" },
    };
    expect(AlarmRuleDocSchema.safeParse(threshold).success).toBe(false);
  });
  it("PATCH accepts source alone", () => {
    expect(AlarmRulePatchSchema.safeParse({ source: { mode: "sum" } }).success).toBe(true);
    expect(AlarmRulePatchSchema.safeParse({}).success).toBe(false);
  });
});
