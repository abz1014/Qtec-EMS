/**
 * Report-lite (W6): the document stored for one generated "Energy usage" run (library kind `report`).
 * A run is a snapshot: numbers come from GET /energy/nodes at generation time (the one energy
 * truth), so a saved run reopens exactly as it was printed. Times are site time (Asia/Karachi).
 */
import { z } from "zod";
import { REPORT_TEMPLATE_IDS, ReportModelSchema, ReportParamsSchema } from "./reports";

export const REPORT_SCHEMA_VERSION = 1 as const;
export const REPORT_TEMPLATES = ["energy_usage"] as const;
export type ReportTemplate = (typeof REPORT_TEMPLATES)[number];

/** Bits of ReportBucket.flags per source are kept per bucket (any source): 1 partial, 2 gap, 4 reset. */
export const REPORT_FLAG_PARTIAL = 1;
export const REPORT_FLAG_GAP = 2;
export const REPORT_FLAG_RESET = 4;

const Iso = /* @__PURE__ */ z.string().min(10).max(40);

export const ReportSourceSchema = /* @__PURE__ */ z.object({
  /** Hierarchy node id, `unassigned:<deviceId>` or `retired:<nodeId>`. */
  id: /* @__PURE__ */ z.string().min(1).max(128),
  label: /* @__PURE__ */ z.string().max(200),
  /** How the source was measured: device, total meter, sum of children, nothing. */
  mode: /* @__PURE__ */ z.enum(["device", "total", "sum", "empty", "unknown"]),
  meterCount: /* @__PURE__ */ z.number().int().min(0).max(100000),
  /** Total over the period from the energy service; null when there is no data. */
  total: /* @__PURE__ */ z.number().finite().nullable(),
  complete: /* @__PURE__ */ z.boolean(),
  partialBuckets: /* @__PURE__ */ z.number().int().min(0),
  gapBuckets: /* @__PURE__ */ z.number().int().min(0),
  /** Estimated (gap) minutes in the period: per period the most any meter of the source had; absent when none. */
  gapMinutes: /* @__PURE__ */ z.number().int().min(0).optional(),
  /** Longest run of periods with estimated minutes, in minutes; absent when none. */
  longestGapMinutes: /* @__PURE__ */ z.number().int().min(0).optional(),
  /** Energy of gaps over 7 days (kWh), in no period and not in `total`; absent when none. */
  unallocated: /* @__PURE__ */ z.number().finite().min(0).optional(),
  resetBuckets: /* @__PURE__ */ z.number().int().min(0),
  missingBuckets: /* @__PURE__ */ z.number().int().min(0),
});
export type ReportSource = z.infer<typeof ReportSourceSchema>;

export const ReportBucketSchema = /* @__PURE__ */ z.object({
  /** Bucket start, site ISO with +05:00. */
  ts: Iso,
  /** One value per source (same order as `sources`); null = no data, never 0. */
  values: /* @__PURE__ */ z.array(/* @__PURE__ */ z.number().finite().nullable()).max(200),
  /** OR of the REPORT_FLAG_* bits over the sources. */
  flags: /* @__PURE__ */ z.number().int().min(0).max(7),
});
export type ReportBucket = z.infer<typeof ReportBucketSchema>;

export const EnergyUsageReportDocSchema = /* @__PURE__ */ z.object({
  schemaVersion: /* @__PURE__ */ z.literal(REPORT_SCHEMA_VERSION),
  template: /* @__PURE__ */ z.literal("energy_usage"),
  siteId: /* @__PURE__ */ z.string().max(64).nullable(),
  siteName: /* @__PURE__ */ z.string().max(200),
  tz: /* @__PURE__ */ z.literal("Asia/Karachi"),
  generatedAt: Iso,
  generatedBy: /* @__PURE__ */ z.string().max(200),
  period: /* @__PURE__ */ z.object({
    preset: /* @__PURE__ */ z.string().max(32),
    label: /* @__PURE__ */ z.string().max(100),
    from: Iso,
    /** Exclusive. */
    to: Iso,
  }),
  rollup: /* @__PURE__ */ z.enum(["hour", "day", "month"]),
  tagKey: /* @__PURE__ */ z.string().max(64),
  unit: /* @__PURE__ */ z.string().max(16),
  includeQuality: /* @__PURE__ */ z.boolean(),
  /** Site emission factor (kgCO2e per kWh) when it was set at generation; the report then shows carbon. */
  emissionFactorKgPerKwh: /* @__PURE__ */ z.number().finite().positive().nullable().optional(),
  sources: /* @__PURE__ */ z.array(ReportSourceSchema).min(1).max(200),
  buckets: /* @__PURE__ */ z.array(ReportBucketSchema).max(2000),
  /**
   * Set when, at generation, no selected source measured part of another (nesting pruned, no shared meter), so the
   * source totals may be added. Absent in older documents: then a run of several sources gets no grand total.
   */
  sourcesDisjoint: /* @__PURE__ */ z.boolean().optional(),
  /** Plain-language data-quality notes (empty when not requested). */
  notes: /* @__PURE__ */ z.array(/* @__PURE__ */ z.string().max(500)).max(500),
  /**
   * What the "average" divides by (B-1, `energyAverage.ts`): the time with data in the unit of the grain, fixed when
   * the report was made. Absent in documents saved before it existed (their old figure stays, with a dash note).
   */
  average: /* @__PURE__ */ z
    .object({
      unit: /* @__PURE__ */ z.enum(["hour", "day", "month"]),
      dataUnits: /* @__PURE__ */ z.number().finite().min(0),
      periodUnits: /* @__PURE__ */ z.number().finite().min(0),
      estimatedMinutes: /* @__PURE__ */ z.number().finite().min(0),
      /** Set when the period was still running when the report was made (answer 2b). */
      running: /* @__PURE__ */ z
        .object({
          asOf: /* @__PURE__ */ z.string().max(40),
          shift: /* @__PURE__ */ z.string().max(40).nullable(),
        })
        .optional(),
    })
    .optional(),
  /** Energy cost of the period (tariff engine), when the run computed it; absent in older documents. */
  cost: /* @__PURE__ */ z
    .object({
      /** Null when no tariff is set or there is no data. */
      totalPkr: /* @__PURE__ */ z.number().finite().nullable(),
      /** True when some buckets had no cost (the total is a lower bound). */
      partial: /* @__PURE__ */ z.boolean(),
      computedAt: Iso,
    })
    .optional(),
});
export type EnergyUsageReportDoc = z.infer<typeof EnergyUsageReportDocSchema>;

/**
 * A saved server run of templates 2 to 6 (library kind `report`): the model the template built, with the
 * params it was built from. `energy_usage` keeps its own document above.
 */
export const ServerReportDocSchema = /* @__PURE__ */ z.object({
  schemaVersion: /* @__PURE__ */ z.literal(REPORT_SCHEMA_VERSION),
  template: /* @__PURE__ */ z.enum(REPORT_TEMPLATE_IDS).exclude(["energy_usage"]),
  params: ReportParamsSchema,
  model: ReportModelSchema,
  generatedAt: Iso,
  generatedBy: /* @__PURE__ */ z.string().max(200),
});
export type ServerReportDoc = z.infer<typeof ServerReportDocSchema>;
