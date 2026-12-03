/**
 * DashboardDoc v1: a dashboard is a JSON document rendered on a fixed 12-column grid. Position is list
 * order; each gadget has a span preset. Stored as JSON by the API (AD-A2); validated with this schema on
 * both sides.
 */
import { z } from "zod";
import { CompareModeSchema, PeriodPresetSchema } from "./periodSchemas";

export const DASHBOARD_SCHEMA_VERSION = 1 as const;

/** Gadget types the app already renders (registered in the web gadget registry). */
export const LEGACY_GADGET_TYPES = [
  "kpi",
  "period_compare",
  "ranking",
  "heatmap",
  "line_profile",
  "recent_events",
  "device_status",
  /** Period energy total with a like-for-like comparison. */
  "energy_kpi",
  /** Peak demand against the contract MDI. */
  "demand_mdi",
  /** Energy-weighted power factor. */
  "power_factor",
  /** Meters online plus data health. */
  "fleet_health",
  /** Node incomer versus the sum of its children. */
  "energy_balance",
  /** Carbon today and this month: energy from the shared energy service times the site emission factor. */
  "carbon",
] as const;

/**
 * Gadget types added for the redesign (X0.1). The schema accepts them now so system dashboards and the
 * data-source table (`GADGET_META` in gadgets.ts) can be authored; the web registry adds each renderer in
 * its own task. Until a renderer exists the type is listed in the web registry as "not yet registered".
 */
export const REDESIGN_GADGET_TYPES = [
  /** Cost split (off-peak, peak, MDI, fixed) from `GET /cost`; Preview until a tariff is set. */
  "cost_breakdown",
  /** Total energy cost per day / by component / by area (`options.view`); Preview until a tariff is set. */
  "cost_total",
  /** Open-Meteo weather for the site location; hidden or greyed when the feed is offline. */
  "weather",
  /** ITIC / CBEMA scatter of voltage events (duration vs magnitude). Events under about 5 s are not seen. */
  "itic_scatter",
  /** Daily energy bars with power factor line. */
  "energy_pf_combo",
  /** Meter energy ranking by day. */
  "ranking_by_day",
  /** One quantity over time: voltage or current unbalance, power factor, frequency, THD (`options.quantity`). */
  "quantity_trend",
  /** Incomer versus sum of children, per area. */
  "balance_by_area",
  /** Energy flow: node to children to residual. */
  "sankey",
  /** Alarm counts by priority / type over a period. */
  "alarm_summary",
  /** Power factor gauge (no surcharge text). */
  "pf_gauge",
  /** Carbon trend against `co2_target_kg_per_month` (B5.0). */
  "co2_trend",
  /** Energy divided by a user-entered denominator, e.g. kWh per tonne (B5.0). */
  "normalised_kpi",
] as const;

export const GADGET_TYPES = [
  ...LEGACY_GADGET_TYPES,
  ...REDESIGN_GADGET_TYPES,
] as const;
export type GadgetType = (typeof GADGET_TYPES)[number];

export const GADGET_SPANS = [3, 4, 5, 6, 12] as const;
export type GadgetSpan = (typeof GADGET_SPANS)[number];

/**
 * What a gadget reads. Meter-agnostic: a device, or a hierarchy node that resolves to devices later
 * (node ids are a placeholder until A12 `resolveSources`). An empty list means "all enabled devices".
 */
export const GadgetSourceSchema = /* @__PURE__ */ z.discriminatedUnion("kind", [
  /* @__PURE__ */ z.object({ kind: /* @__PURE__ */ z.literal("device"), id: /* @__PURE__ */ z.string().min(1).max(64) }),
  /* @__PURE__ */ z.object({ kind: /* @__PURE__ */ z.literal("node"), id: /* @__PURE__ */ z.string().min(1).max(64) }),
]);
export type GadgetSource = z.infer<typeof GadgetSourceSchema>;

export const GadgetDocSchema = /* @__PURE__ */ z.object({
  id: /* @__PURE__ */ z.string().min(1).max(64),
  type: /* @__PURE__ */ z.enum(GADGET_TYPES),
  title: /* @__PURE__ */ z.string().trim().min(1).max(120),
  span: /* @__PURE__ */ z.union([
    /* @__PURE__ */ z.literal(3),
    /* @__PURE__ */ z.literal(4),
    /* @__PURE__ */ z.literal(5),
    /* @__PURE__ */ z.literal(6),
    /* @__PURE__ */ z.literal(12),
  ]),
  sources: /* @__PURE__ */ z.array(GadgetSourceSchema).max(200).default([]),
  /** Tag key (e.g. a power or energy tag). Optional: each gadget type has a default. */
  measurement: /* @__PURE__ */ z.string().min(1).max(64).optional(),
  period: PeriodPresetSchema.default("today_over_yesterday"),
  compare: CompareModeSchema.default("none"),
  /**
   * Allowed periods for this gadget's period dropdown (the mockup lists them per gadget). Empty or absent =
   * the type's default list (`GADGET_META` in gadgets.ts). `period` must be one of them when given.
   */
  periods: /* @__PURE__ */ z.array(PeriodPresetSchema).max(12).optional(),
  /** Mockup grid cell: width and height in grid cells, optional explicit column and row (1-based). */
  cell: /* @__PURE__ */ z
    .object({
      w: /* @__PURE__ */ z.number().int().min(1).max(12).default(1),
      h: /* @__PURE__ */ z.number().int().min(1).max(12).default(1),
      c: /* @__PURE__ */ z.number().int().min(1).max(12).optional(),
      r: /* @__PURE__ */ z.number().int().min(1).max(12).optional(),
    })
    .optional(),
  /** Trend library item id opened by "Open in trend" (e.g. `site-load`, `energy-meter`). */
  trendId: /* @__PURE__ */ z.string().min(1).max(64).optional(),
  /** Preview badge text shown in the gadget header; absent = real data, no badge. */
  badge: /* @__PURE__ */ z.string().trim().min(1).max(80).optional(),
  /** Subtitle override; absent = the period range and "(Pakistan Time)". */
  subtitle: /* @__PURE__ */ z.string().trim().min(1).max(160).optional(),
  /** Per-type options; validated by the gadget registry, opaque to storage. */
  options: /* @__PURE__ */ z.record(/* @__PURE__ */ z.string(), /* @__PURE__ */ z.unknown()).default({}),
});
export type GadgetDoc = z.infer<typeof GadgetDocSchema>;

export const DashboardDocSchema = /* @__PURE__ */ z
  .object({
    id: /* @__PURE__ */ z.string().min(1).max(64),
    name: /* @__PURE__ */ z.string().trim().min(1).max(200),
    schemaVersion: /* @__PURE__ */ z.literal(DASHBOARD_SCHEMA_VERSION),
    gadgets: /* @__PURE__ */ z.array(GadgetDocSchema).max(48),
    /** Mockup grid: columns, rows, minimum row height (px) and gap (px). Absent = the 12-column span layout. */
    layout: /* @__PURE__ */ z
      .object({
        cols: /* @__PURE__ */ z.number().int().min(1).max(12),
        rows: /* @__PURE__ */ z.number().int().min(1).max(24),
        minRow: /* @__PURE__ */ z.number().int().min(100).max(1000).optional(),
        gap: /* @__PURE__ */ z.number().int().min(0).max(32).optional(),
      })
      .optional(),
  })
  .superRefine((doc, ctx) => {
    const seen = new Set<string>();
    doc.gadgets.forEach((g, i) => {
      if (seen.has(g.id))
        ctx.addIssue({
          code: "custom",
          path: ["gadgets", i, "id"],
          message: `Duplicate gadget id "${g.id}"`,
        });
      seen.add(g.id);
      if (g.periods && g.periods.length > 0 && !g.periods.includes(g.period))
        ctx.addIssue({
          code: "custom",
          path: ["gadgets", i, "period"],
          message: `Period "${g.period}" is not in the gadget's period list`,
        });
    });
  });
export type DashboardDoc = z.infer<typeof DashboardDocSchema>;

/** Parse untrusted JSON (a stored doc or an import). Throws a ZodError with paths on failure. */
export function parseDashboardDoc(input: unknown): DashboardDoc {
  return DashboardDocSchema.parse(input);
}

export function safeParseDashboardDoc(input: unknown) {
  return DashboardDocSchema.safeParse(input);
}
