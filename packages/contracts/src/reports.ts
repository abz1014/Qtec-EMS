/**
 * Report engine contracts (B5.0). The W6 `energy_usage` document stays in report.ts (a saved run of the
 * client-side report); these are the server-side templates, parameters and run records.
 *
 * Meter-selection rules for report sources: an empty source list means the site total meter; an ancestor
 * wins over its descendants (never both); retired meters are never counted.
 */
import { z } from "zod";
import { PeriodPresetSchema } from "./periodSchemas";

export const REPORT_TEMPLATE_IDS = [
  "energy_usage",
  "demand_mdi",
  "power_factor",
  "data_health",
  "alarm_summary",
  "co2",
] as const;
export type ReportTemplateId = (typeof REPORT_TEMPLATE_IDS)[number];

/** Mockup library item ids (`reports` tab) for each template. */
export const REPORT_TEMPLATE_SLUGS: Record<ReportTemplateId, string> = {
  energy_usage: "energy-usage",
  demand_mdi: "demand-mdi",
  power_factor: "power-factor",
  data_health: "data-health",
  alarm_summary: "alarm-summary",
  co2: "co2",
};

/** Templates still shown with the Preview badge until their backend (B5.4/B5.5) lands. */
export const REPORT_PREVIEW_TEMPLATES: readonly ReportTemplateId[] = [
  "demand_mdi",
  "power_factor",
  "data_health",
  "alarm_summary",
  "co2",
];

export const REPORT_FORMATS = ["pdf", "xlsx", "csv"] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

export const REPORT_RUN_STATUSES = ["queued", "running", "done", "failed", "cancelled"] as const;
export type ReportRunStatus = (typeof REPORT_RUN_STATUSES)[number];

export const REPORT_MAX_FILE_BYTES = 20 * 1024 * 1024;

export const ReportParamsSchema = /* @__PURE__ */ z.object({
  template: /* @__PURE__ */ z.enum(REPORT_TEMPLATE_IDS),
  /** Hierarchy node ids or device ids; empty = the site total meter. */
  sources: /* @__PURE__ */ z
    .array(/* @__PURE__ */ z.object({ kind: /* @__PURE__ */ z.enum(["device", "node"]), id: /* @__PURE__ */ z.string().min(1).max(64) }))
    .max(200)
    .default([]),
  period: PeriodPresetSchema,
  /** Compare with the previous period of the same shape. */
  compare: /* @__PURE__ */ z.boolean().default(false),
  includeQuality: /* @__PURE__ */ z.boolean().default(false),
  /** Template-specific extras (power-factor threshold, ...); validated by the template. */
  options: /* @__PURE__ */ z.record(/* @__PURE__ */ z.string(), /* @__PURE__ */ z.unknown()).default({}),
});
export type ReportParams = z.infer<typeof ReportParamsSchema>;

/** POST /reports/preview body. */
export const ReportPreviewRequestSchema = ReportParamsSchema;
/** POST /reports/runs body. */
export const ReportRunRequestSchema = /* @__PURE__ */ z.object({
  params: ReportParamsSchema,
  format: /* @__PURE__ */ z.enum(REPORT_FORMATS),
});
export type ReportRunRequest = z.infer<typeof ReportRunRequestSchema>;

export interface ReportTemplateInfo {
  id: ReportTemplateId;
  label: string;
  description: string;
  preview: boolean;
}

export interface ReportRunDto {
  id: string;
  siteId: string;
  template: ReportTemplateId;
  params: ReportParams;
  format: ReportFormat;
  status: ReportRunStatus;
  error: string | null;
  requestedBy: string;
  requestedAt: string;
  finishedAt: string | null;
  fileName: string | null;
  fileSize: number | null;
}

/** The common table model a template produces and every renderer (CSV, XLSX, PDF) consumes. */
export interface ReportModel {
  title: string;
  subtitle: string;
  generatedAt: string;
  generatedBy: string;
  columns: { key: string; label: string; unit?: string; align?: "left" | "right" }[];
  rows: (string | number | null)[][];
  /** Data-quality notes; incomplete data is flagged, never filled. */
  notes: string[];
}
