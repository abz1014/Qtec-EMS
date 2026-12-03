/**
 * DashboardDoc v1: a dashboard is a JSON document rendered on a fixed 12-column grid. Position is list
 * order; each gadget has a span preset. Stored as JSON by the API (AD-A2); validated with this schema on
 * both sides.
 */
import { z } from "zod";
import { CompareModeSchema, PeriodPresetSchema } from "./periods";

export const DASHBOARD_SCHEMA_VERSION = 1 as const;

export const GADGET_TYPES = [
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
export type GadgetType = (typeof GADGET_TYPES)[number];

export const GADGET_SPANS = [3, 4, 5, 6, 12] as const;
export type GadgetSpan = (typeof GADGET_SPANS)[number];

/**
 * What a gadget reads. Meter-agnostic: a device, or a hierarchy node that resolves to devices later
 * (node ids are a placeholder until A12 `resolveSources`). An empty list means "all enabled devices".
 */
export const GadgetSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("device"), id: z.string().min(1).max(64) }),
  z.object({ kind: z.literal("node"), id: z.string().min(1).max(64) }),
]);
export type GadgetSource = z.infer<typeof GadgetSourceSchema>;

export const GadgetDocSchema = z.object({
  id: z.string().min(1).max(64),
  type: z.enum(GADGET_TYPES),
  title: z.string().trim().min(1).max(120),
  span: z.union([
    z.literal(3),
    z.literal(4),
    z.literal(5),
    z.literal(6),
    z.literal(12),
  ]),
  sources: z.array(GadgetSourceSchema).max(200).default([]),
  /** Tag key (e.g. a power or energy tag). Optional: each gadget type has a default. */
  measurement: z.string().min(1).max(64).optional(),
  period: PeriodPresetSchema.default("today_over_yesterday"),
  compare: CompareModeSchema.default("none"),
  /** Per-type options; validated by the gadget registry, opaque to storage. */
  options: z.record(z.string(), z.unknown()).default({}),
});
export type GadgetDoc = z.infer<typeof GadgetDocSchema>;

export const DashboardDocSchema = z
  .object({
    id: z.string().min(1).max(64),
    name: z.string().trim().min(1).max(200),
    schemaVersion: z.literal(DASHBOARD_SCHEMA_VERSION),
    gadgets: z.array(GadgetDocSchema).max(48),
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
