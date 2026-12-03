/**
 * Report-lite (W6): the document stored for one generated "Energy usage" run (library kind `report`).
 * A run is a snapshot: numbers come from GET /energy/nodes at generation time (the one energy
 * truth), so a saved run reopens exactly as it was printed. Times are site time (Asia/Karachi).
 */
import { z } from "zod";

export const REPORT_SCHEMA_VERSION = 1 as const;
export const REPORT_TEMPLATES = ["energy_usage"] as const;
export type ReportTemplate = (typeof REPORT_TEMPLATES)[number];

/** Bits of ReportBucket.flags per source are kept per bucket (any source): 1 partial, 2 gap, 4 reset. */
export const REPORT_FLAG_PARTIAL = 1;
export const REPORT_FLAG_GAP = 2;
export const REPORT_FLAG_RESET = 4;

const Iso = z.string().min(10).max(40);

export const ReportSourceSchema = z.object({
  /** Hierarchy node id, `unassigned:<deviceId>` or `retired:<nodeId>`. */
  id: z.string().min(1).max(128),
  label: z.string().max(200),
  /** How the source was measured: device, total meter, sum of children, nothing. */
  mode: z.enum(["device", "total", "sum", "empty", "unknown"]),
  meterCount: z.number().int().min(0).max(100000),
  /** Total over the period from the energy service; null when there is no data. */
  total: z.number().finite().nullable(),
  complete: z.boolean(),
  partialBuckets: z.number().int().min(0),
  gapBuckets: z.number().int().min(0),
  resetBuckets: z.number().int().min(0),
  missingBuckets: z.number().int().min(0),
});
export type ReportSource = z.infer<typeof ReportSourceSchema>;

export const ReportBucketSchema = z.object({
  /** Bucket start, site ISO with +05:00. */
  ts: Iso,
  /** One value per source (same order as `sources`); null = no data, never 0. */
  values: z.array(z.number().finite().nullable()).max(200),
  /** OR of the REPORT_FLAG_* bits over the sources. */
  flags: z.number().int().min(0).max(7),
});
export type ReportBucket = z.infer<typeof ReportBucketSchema>;

export const EnergyUsageReportDocSchema = z.object({
  schemaVersion: z.literal(REPORT_SCHEMA_VERSION),
  template: z.literal("energy_usage"),
  siteId: z.string().max(64).nullable(),
  siteName: z.string().max(200),
  tz: z.literal("Asia/Karachi"),
  generatedAt: Iso,
  generatedBy: z.string().max(200),
  period: z.object({
    preset: z.string().max(32),
    label: z.string().max(100),
    from: Iso,
    /** Exclusive. */
    to: Iso,
  }),
  rollup: z.enum(["hour", "day", "month"]),
  tagKey: z.string().max(64),
  unit: z.string().max(16),
  includeQuality: z.boolean(),
  /** Site emission factor (kgCO2e per kWh) when it was set at generation; the report then shows carbon. */
  emissionFactorKgPerKwh: z.number().finite().positive().nullable().optional(),
  sources: z.array(ReportSourceSchema).min(1).max(200),
  buckets: z.array(ReportBucketSchema).max(2000),
  /** Plain-language data-quality notes (empty when not requested). */
  notes: z.array(z.string().max(500)).max(500),
});
export type EnergyUsageReportDoc = z.infer<typeof EnergyUsageReportDocSchema>;
