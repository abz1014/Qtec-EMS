import { describe, expect, it } from "vitest";
import {
  QUANTITY_KEYS,
  kvahFromVah,
  loadPct,
  phaseUnbalancePct,
  tagLabel,
  thdCurrent,
  thdVoltage,
} from "./metrics";
import { KpiDenominatorsPutSchema, normalisedKpi } from "./kpi";
import {
  AckRequestSchema,
  AlarmListQuerySchema,
  AlarmViewDocSchema,
  BulkAckRequestSchema,
  ShelveRequestSchema,
} from "./alarmApi";
import {
  ReportParamsSchema,
  ReportRunRequestSchema,
  REPORT_PREVIEW_TEMPLATES,
  REPORT_TEMPLATE_IDS,
} from "./reports";
import {
  PERMISSIONS,
  ROUTE_ACCESS,
  hasPermission,
  permissionsForRole,
} from "./permissions";
import {
  CORE_ROUTES,
  alarmRulesRoutes,
  alarmsRoutes,
  auditRoutes,
  billingRoutes,
  incidentsRoutes,
  costRoutes,
  deviceExtRoutes,
  kpiRoutes,
  reportsRoutes,
  securityRoutes,
  topologyRoutes,
  trendsRoutes,
  weatherRoutes,
  productionCalendarRoutes,
  energyGuardRoutes,
} from "./routes";
import { AUDIT_ACTIONS } from "./users";
import { DEFAULT_BALANCE_TAG } from "./balance";

describe("metrics", () => {
  it("phase unbalance is the largest deviation from the mean as a share of the mean", () => {
    expect(phaseUnbalancePct([230, 230, 230])).toBe(0);
    expect(phaseUnbalancePct([220, 230, 240])).toBeCloseTo((10 / 230) * 100, 9);
  });
  it("is null (never 0) for missing values, a single phase or a zero mean", () => {
    expect(phaseUnbalancePct([230, null, 230])).toBeNull();
    expect(phaseUnbalancePct([230])).toBeNull();
    expect(phaseUnbalancePct([0, 0, 0])).toBeNull();
    expect(phaseUnbalancePct([230, Number.NaN, 230])).toBeNull();
  });
  it("load percent needs a positive rating", () => {
    expect(loadPct(50, 200)).toBe(25);
    expect(loadPct(50, 0)).toBeNull();
    expect(loadPct(null, 200)).toBeNull();
  });
  it("labels tags and falls back to the key", () => {
    expect(tagLabel("e_act_del")).toBe("Active energy delivered");
    expect(tagLabel("~v_unbalance")).toBe("Voltage unbalance");
    expect(tagLabel("custom_tag")).toBe("custom_tag");
    for (const k of [
      "thd_i_a",
      "thd_i_b",
      "thd_i_c",
      "thd_i_n",
      "thd_v_an",
      "thd_v_bn",
      "thd_v_cn",
      "thd_v_ab",
      "thd_v_bc",
      "thd_v_ca",
      "thd_v_ll",
      "thd_v_ln",
      "e_app_del",
      "e_app_rec",
      "e_app_sum",
      "e_app_net",
    ])
      expect(tagLabel(k)).not.toBe(k);
  });
});

describe("balance default", () => {
  it("is the active energy delivered counter, not e_import", () => {
    expect(DEFAULT_BALANCE_TAG).toBe("e_act_del");
  });
});

describe("kpi", () => {
  it("normalises energy by a positive denominator only", () => {
    expect(normalisedKpi(1000, 4)).toBe(250);
    expect(normalisedKpi(1000, 0)).toBeNull();
    expect(normalisedKpi(null, 4)).toBeNull();
  });
  it("validates the PUT body", () => {
    const entry = {
      id: "k1",
      name: "Output",
      unit: "t",
      periodGrain: "month",
      periodStart: "2026-11-01T00:00:00+05:00",
      value: 120,
    };
    expect(
      KpiDenominatorsPutSchema.safeParse({ entries: [entry] }).success,
    ).toBe(true);
    expect(KpiDenominatorsPutSchema.safeParse({ entries: [] }).success).toBe(
      false,
    );
    expect(KpiDenominatorsPutSchema.safeParse({}).success).toBe(false);
    expect(
      KpiDenominatorsPutSchema.safeParse({ entries: [], remove: [] }).success,
    ).toBe(false);
    expect(
      KpiDenominatorsPutSchema.safeParse({
        entries: [],
        remove: [{ id: "k1", periodStart: "2026-11-01T00:00:00+05:00" }],
      }).success,
    ).toBe(true);
    const bare = KpiDenominatorsPutSchema.safeParse({
      remove: [{ id: "k1", periodStart: "2026-11-01T00:00:00+05:00" }],
    });
    expect(bare.success).toBe(true);
    expect(bare.data?.entries).toEqual([]);
    expect(
      KpiDenominatorsPutSchema.safeParse({
        entries: [entry],
        remove: [{ id: "k1", periodStart: "2026-11-01T00:00:00+05:00" }],
      }).success,
    ).toBe(true);
    expect(
      KpiDenominatorsPutSchema.safeParse({
        entries: [],
        remove: Array.from({ length: 501 }, () => ({
          id: "k1",
          periodStart: "2026-11-01T00:00:00+05:00",
        })),
      }).success,
    ).toBe(false);
    expect(
      KpiDenominatorsPutSchema.safeParse({ entries: [{ ...entry, value: 0 }] })
        .success,
    ).toBe(false);
    expect(
      KpiDenominatorsPutSchema.safeParse({
        entries: [{ ...entry, periodGrain: "week" }],
      }).success,
    ).toBe(false);
  });
  it("accepts only ASCII ids (SQL Server varchar would collapse other characters to '?')", () => {
    const entry = {
      id: "k1",
      name: "Output",
      unit: "t",
      periodGrain: "month",
      periodStart: "2026-11-01T00:00:00+05:00",
      value: 120,
    };
    for (const id of ["Tonnes_2.a-b", "k1"])
      expect(
        KpiDenominatorsPutSchema.safeParse({ entries: [{ ...entry, id }] })
          .success,
      ).toBe(true);
    for (const id of ["پیداوار", "tönnes", "a b", "a/b", "é"]) {
      const r = KpiDenominatorsPutSchema.safeParse({
        entries: [{ ...entry, id }],
      });
      expect(r.success).toBe(false);
      expect(r.error?.issues[0]?.message).toMatch(/letters A-Z/);
      expect(
        KpiDenominatorsPutSchema.safeParse({
          remove: [{ id, periodStart: entry.periodStart }],
        }).success,
      ).toBe(false);
    }
  });
});

describe("alarm API contracts", () => {
  it("parses the list query with defaults and comma lists", () => {
    const q = AlarmListQuerySchema.parse({
      priority: "high,medium",
      deviceId: "a,b",
      limit: "50",
    });
    expect(q).toMatchObject({
      view: "active",
      shelved: "exclude",
      priority: ["high", "medium"],
      deviceId: ["a", "b"],
      limit: 50,
    });
    expect(AlarmListQuerySchema.parse({}).limit).toBe(25);
  });
  it("rejects unsupported page sizes, views and priorities", () => {
    expect(AlarmListQuerySchema.safeParse({ limit: "30" }).success).toBe(false);
    expect(AlarmListQuerySchema.safeParse({ view: "mine" }).success).toBe(
      false,
    );
    expect(AlarmListQuerySchema.safeParse({ priority: "urgent" }).success).toBe(
      false,
    );
  });
  it("limits ack notes and bulk size", () => {
    expect(AckRequestSchema.safeParse({ note: "x".repeat(500) }).success).toBe(
      true,
    );
    expect(AckRequestSchema.safeParse({ note: "x".repeat(501) }).success).toBe(
      false,
    );
    expect(
      BulkAckRequestSchema.safeParse({
        ids: Array.from({ length: 500 }, (_, i) => `a${i}`),
      }).success,
    ).toBe(true);
    expect(
      BulkAckRequestSchema.safeParse({
        ids: Array.from({ length: 501 }, (_, i) => `a${i}`),
      }).success,
    ).toBe(false);
    expect(BulkAckRequestSchema.safeParse({ ids: [] }).success).toBe(false);
  });
  it("shelve needs 5-1440 minutes and a note", () => {
    expect(
      ShelveRequestSchema.safeParse({ minutes: 5, note: "maintenance" })
        .success,
    ).toBe(true);
    expect(
      ShelveRequestSchema.safeParse({ minutes: 4, note: "x" }).success,
    ).toBe(false);
    expect(
      ShelveRequestSchema.safeParse({ minutes: 1441, note: "x" }).success,
    ).toBe(false);
    expect(ShelveRequestSchema.safeParse({ minutes: 60 }).success).toBe(false);
    expect(
      ShelveRequestSchema.safeParse({ minutes: 60, note: " " }).success,
    ).toBe(false);
  });
  it("alarm view doc has defaults", () => {
    const v = AlarmViewDocSchema.parse({ schemaVersion: 1, view: "active" });
    expect(v).toMatchObject({
      view: "active",
      priority: [],
      nodeId: null,
      q: "",
      shelved: "exclude",
    });
    expect(AlarmViewDocSchema.safeParse({ schemaVersion: 2 }).success).toBe(
      false,
    );
  });
});

describe("reports", () => {
  it("lists the six templates and marks none as Preview", () => {
    expect(REPORT_TEMPLATE_IDS).toHaveLength(6);
    expect(REPORT_PREVIEW_TEMPLATES).toHaveLength(0);
  });
  it("validates params and run requests", () => {
    const params = { template: "energy_usage", period: "last_month" };
    const p = ReportParamsSchema.parse(params);
    expect(p.sources).toEqual([]);
    expect(
      ReportRunRequestSchema.safeParse({ params, format: "xlsx" }).success,
    ).toBe(true);
    expect(
      ReportRunRequestSchema.safeParse({ params, format: "docx" }).success,
    ).toBe(false);
    expect(
      ReportParamsSchema.safeParse({ ...params, template: "billing" }).success,
    ).toBe(false);
  });
});

describe("permissions and route registry", () => {
  it("adds the planned permissions at the planned roles", () => {
    expect(PERMISSIONS["alarms.shelve"]).toBe("operator");
    expect(PERMISSIONS["energy.review"]).toBe("engineer");
    expect(hasPermission("operator", "energy.review")).toBe(false);
    expect(hasPermission("admin", "energy.review")).toBe(true);
    expect(PERMISSIONS["devices.settings.write"]).toBe("engineer");
    expect(PERMISSIONS["security.manage"]).toBe("admin");
    expect(PERMISSIONS["reports.run"]).toBe("viewer");
    expect(PERMISSIONS["reports.read.all"]).toBe("engineer");
    expect(hasPermission("engineer", "reports.read.all")).toBe(true);
    expect(hasPermission("operator", "reports.read.all")).toBe(false);
    expect(hasPermission("viewer", "reports.run")).toBe(true);
    expect(hasPermission("operator", "devices.settings.write")).toBe(false);
    expect(permissionsForRole("admin")).toContain("security.manage");
  });
  it("composes ROUTE_ACCESS from the per-feature files", () => {
    expect(Object.keys(ROUTE_ACCESS).sort()).toEqual(
      [
        ...Object.keys(CORE_ROUTES),
        ...Object.keys(alarmsRoutes),
        ...Object.keys(alarmRulesRoutes),
        ...Object.keys(incidentsRoutes),
        ...Object.keys(auditRoutes),
        ...Object.keys(trendsRoutes),
        ...Object.keys(deviceExtRoutes),
        ...Object.keys(reportsRoutes),
        ...Object.keys(kpiRoutes),
        ...Object.keys(costRoutes),
        ...Object.keys(billingRoutes),
        ...Object.keys(weatherRoutes),
        ...Object.keys(productionCalendarRoutes),
        ...Object.keys(topologyRoutes),
        ...Object.keys(securityRoutes),
        ...Object.keys(energyGuardRoutes),
      ].sort(),
    );
    expect(ROUTE_ACCESS["GET /health"]).toBe("public");
    expect(ROUTE_ACCESS["PUT /hierarchy"]).toBe("hierarchy.write");
  });
  it("keeps the existing route set, with every access rule a known value", () => {
    expect(Object.keys(CORE_ROUTES)).toHaveLength(47);
    for (const a of Object.values(ROUTE_ACCESS))
      expect(a === "public" || a === "authenticated" || a in PERMISSIONS).toBe(
        true,
      );
  });
  it("audit actions stay unique and keep the existing ones", () => {
    expect(new Set(AUDIT_ACTIONS).size).toBe(AUDIT_ACTIONS.length);
    for (const a of [
      "login_ok",
      "alarm_ack",
      "alarm_rule_delete",
      "report_run",
      "kpi_denominator_update",
      "alarm_shelve",
    ])
      expect(AUDIT_ACTIONS).toContain(a);
  });
});

describe("THD and kVAh quantity keys (M1)", () => {
  it("voltage THD prefers thd_v_ln and falls back to the mean of the L-N values", () => {
    expect(
      thdVoltage({ thd_v_ln: 2.4, thd_v_an: 9, thd_v_bn: 9, thd_v_cn: 9 }),
    ).toBe(2.4);
    expect(thdVoltage({ thd_v_an: 2, thd_v_bn: 3, thd_v_cn: 4 })).toBe(3);
    expect(
      thdVoltage({ thd_v_ln: null, thd_v_an: 2, thd_v_bn: 3, thd_v_cn: 4 }),
    ).toBe(3);
    expect(thdVoltage({ thd_v_an: 2, thd_v_bn: 3 })).toBeNull();
    // delta / 3-wire meter: L-N values are NaN, so L-L is used and the gadget must not show "Not measured"
    const nan = Number.NaN;
    expect(
      thdVoltage({
        thd_v_ln: nan,
        thd_v_an: nan,
        thd_v_bn: nan,
        thd_v_cn: nan,
        thd_v_ll: 2.6,
      }),
    ).toBe(2.6);
    expect(
      thdVoltage({
        thd_v_ln: nan,
        thd_v_an: nan,
        thd_v_bn: nan,
        thd_v_cn: nan,
        thd_v_ab: 2,
        thd_v_bc: 3,
        thd_v_ca: 4,
      }),
    ).toBe(3);
    expect(
      thdVoltage({ thd_v_ln: nan, thd_v_ll: nan, thd_v_ab: 2, thd_v_bc: 3 }),
    ).toBeNull();
    expect(thdVoltage({})).toBeNull();
  });
  it("current THD is the mean of the three phases, never partial", () => {
    expect(thdCurrent({ thd_i_a: 6, thd_i_b: 9, thd_i_c: 12 })).toBe(9);
    expect(thdCurrent({ thd_i_a: 6, thd_i_b: 9 })).toBeNull();
    expect(
      thdCurrent({ thd_i_a: 6, thd_i_b: Number.NaN, thd_i_c: 12 }),
    ).toBeNull();
  });
  it("kVAh comes from the VAh counter", () => {
    expect(QUANTITY_KEYS.kvah).toEqual(["e_app_del"]);
    expect(kvahFromVah(1_500_000)).toBe(1500);
    expect(kvahFromVah(null)).toBeNull();
  });
});

describe("AlarmViewDoc period and pageSize", () => {
  it("defaults period to last_30d with no pageSize, and accepts every toolbar period", () => {
    const v = AlarmViewDocSchema.parse({ schemaVersion: 1, view: "active" });
    expect(v.period).toBe("last_30d");
    expect(v.pageSize).toBeUndefined();
    for (const period of [
      "last_24h",
      "last_7d",
      "this_week",
      "last_30d",
      "this_month",
      "all",
    ]) {
      expect(
        AlarmViewDocSchema.safeParse({
          schemaVersion: 1,
          view: "active",
          period,
          pageSize: 50,
        }).success,
      ).toBe(true);
    }
  });
  it("requires view and rejects unknown keys", () => {
    expect(AlarmViewDocSchema.safeParse({ schemaVersion: 1 }).success).toBe(
      false,
    );
    expect(
      AlarmViewDocSchema.safeParse({ schemaVersion: 1, view: "active", foo: 1 })
        .success,
    ).toBe(false);
    expect(
      AlarmViewDocSchema.safeParse({
        schemaVersion: 1,
        series: [{ source: { kind: "device", id: "d1" }, tagKey: "p" }],
      }).success,
    ).toBe(false);
  });
  it("rejects unknown periods and out-of-range page sizes", () => {
    expect(
      AlarmViewDocSchema.safeParse({
        schemaVersion: 1,
        view: "active",
        period: "today",
      }).success,
    ).toBe(false);
    expect(
      AlarmViewDocSchema.safeParse({
        schemaVersion: 1,
        view: "active",
        pageSize: 5,
      }).success,
    ).toBe(false);
    expect(
      AlarmViewDocSchema.safeParse({
        schemaVersion: 1,
        view: "active",
        pageSize: 101,
      }).success,
    ).toBe(false);
    expect(
      AlarmViewDocSchema.safeParse({
        schemaVersion: 1,
        view: "active",
        pageSize: 25.5,
      }).success,
    ).toBe(false);
  });
});
