/**
 * Report engine contracts (B5.0). The W6 `energy_usage` document stays in report.ts (a saved run of the
 * client-side report); these are the server-side templates, parameters and run records.
 *
 * Meter-selection rules for report sources: an empty source list means the site total meter; an ancestor
 * wins over its descendants (never both); retired meters are never counted.
 */
import { z } from "zod";
import { PeriodPresetSchema } from "./periodSchemas";
import { bucketStarts, type PeriodCut, type PeriodGrain } from "./periods";
import { reportBucketStarts, reportRawRange } from "./reportPeriod";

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

/** Templates still shown with the Preview badge. None now: every template shows real data (B5.6c, DEV-012 changed). */
export const REPORT_PREVIEW_TEMPLATES: readonly ReportTemplateId[] = [];

export const REPORT_FORMATS = ["pdf", "xlsx", "csv"] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

export const REPORT_RUN_STATUSES = [
  "queued",
  "running",
  "done",
  "failed",
  "cancelled",
] as const;
export type ReportRunStatus = (typeof REPORT_RUN_STATUSES)[number];

export const REPORT_MAX_FILE_BYTES = 20 * 1024 * 1024;

/** Rows a single run may hold; B5.1a fails a bigger model and B5.4e refuses such a request up front (422). */
export const REPORT_MAX_RUN_ROWS = 10_000;
/** Longest custom range, in days. */
export const REPORT_MAX_CUSTOM_DAYS = 366;
/** The hourly rollup is offered for at most this many days. */
export const REPORT_MAX_HOURLY_DAYS = 7;
export const REPORT_HOURLY_NOTICE =
  "Hourly rollup is limited to 7 days, so this report uses Daily.";

export const REPORT_ROLLUPS = ["hour", "day", "month"] as const;
export type ReportRollup = (typeof REPORT_ROLLUPS)[number];

const DAY_MS = 24 * 3_600_000;
const toMs = (v: number | string): number =>
  typeof v === "number" ? v : Date.parse(v);

/** Offset-carrying site/UTC ISO time: ends in Z or +-HH:MM, so a request means the same instant on every server. */
const OffsetIso = /* @__PURE__ */ z
  .string()
  .min(10)
  .max(40)
  .regex(
    /(Z|[+-]\d{2}:\d{2})$/,
    "Use a time with an offset, e.g. 2026-12-01T00:00:00+05:00",
  );

/** The unrefined params object, for `.pick/.omit/.partial/.extend`; `ReportParamsSchema` adds the custom-range checks. */
export const ReportParamsBaseSchema = /* @__PURE__ */ z.object({
  template: /* @__PURE__ */ z.enum(REPORT_TEMPLATE_IDS),
  /** Site the report is for; absent = the caller's only/default site (older clients). */
  siteId: /* @__PURE__ */ z.string().min(1).max(64).optional(),
  /** Hierarchy node ids or device ids; empty = the site total meter. */
  sources: /* @__PURE__ */ z
    .array(
      /* @__PURE__ */ z.object({
        kind: /* @__PURE__ */ z.enum(["device", "node"]),
        id: /* @__PURE__ */ z.string().min(1).max(64),
      }),
    )
    .max(200)
    .default([]),
  /** A preset, "last_week" (reports only: the Monday-based week before this one), or "custom" with `from`/`to`. */
  period: /* @__PURE__ */ z.union([
    PeriodPresetSchema,
    /* @__PURE__ */ z.literal("last_week"),
    /* @__PURE__ */ z.literal("custom"),
  ]),
  /** Custom range, site ISO (+05:00); `to` is exclusive. Required, and only read, when period is "custom". */
  from: OffsetIso.optional(),
  to: OffsetIso.optional(),
  /** Requested rollup; the effective one is `reportRollup(from, to, rollup)`. */
  rollup: /* @__PURE__ */ z.enum(REPORT_ROLLUPS).default("day"),
  /** Compare with the previous period of the same shape. */
  compare: /* @__PURE__ */ z.boolean().default(false),
  includeQuality: /* @__PURE__ */ z.boolean().default(false),
  /** Template-specific extras (power-factor threshold, ...); validated by the template. */
  options: /* @__PURE__ */ z
    .record(/* @__PURE__ */ z.string(), /* @__PURE__ */ z.unknown())
    .default({}),
});

export const ReportParamsSchema =
  /* @__PURE__ */ ReportParamsBaseSchema.superRefine((p, ctx) => {
    if (p.period !== "custom") return;
    for (const k of ["from", "to"] as const) {
      if (p[k] === undefined)
        ctx.addIssue({
          code: "custom",
          path: [k],
          message: `${k} is required for a custom range`,
        });
      else if (!Number.isFinite(Date.parse(p[k]!)))
        ctx.addIssue({
          code: "custom",
          path: [k],
          message: `${k} is not a valid date`,
        });
    }
    if (p.from === undefined || p.to === undefined) return;
    const a = Date.parse(p.from);
    const b = Date.parse(p.to);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return;
    if (b <= a)
      ctx.addIssue({
        code: "custom",
        path: ["to"],
        message: "The end must be after the start",
      });
    else if (b - a > REPORT_MAX_CUSTOM_DAYS * DAY_MS)
      ctx.addIssue({
        code: "custom",
        path: ["to"],
        message: `A custom range is at most ${REPORT_MAX_CUSTOM_DAYS} days`,
      });
  });
export type ReportParams = z.infer<typeof ReportParamsSchema>;

/** The rollup a report really uses: hourly is limited to 7 days and falls back to Daily with a notice. */
export function reportRollup(
  from: number | string,
  to: number | string,
  rollup: ReportRollup,
): { rollup: ReportRollup; notice: string | null } {
  if (
    rollup === "hour" &&
    toMs(to) - toMs(from) > REPORT_MAX_HOURLY_DAYS * DAY_MS
  )
    return { rollup: "day", notice: REPORT_HOURLY_NOTICE };
  return { rollup, notice: null };
}

/**
 * Rows a run of these params builds: buckets x sources when a per-source table is built (the default), else
 * the bucket count. An empty source list counts as one source (the site total). A preset resolves against `now`.
 */
export function estimateReportRows(
  params: Pick<
    ReportParams,
    "period" | "from" | "to" | "rollup" | "sources"
  > & { template?: ReportTemplateId },
  opts: { now?: number; perSource?: boolean; cut?: PeriodCut | null } = {},
): number {
  const w = reportRawRange(
    { template: "energy_usage", ...params },
    opts.now ?? Date.now(),
    opts.cut,
  );
  if (
    params.period === "custom" &&
    (!Number.isFinite(w.from) || !Number.isFinite(w.to) || w.to <= w.from)
  )
    return 0;
  const grain: PeriodGrain = reportRollup(w.from, w.to, params.rollup).rollup;
  // legacy count: the buckets from `from` to the end of the period, unclamped (a guard on size, not the report itself)
  const starts = w.production
    ? reportBucketStarts(w.from, w.to, grain, w.production).starts
    : bucketStarts(w.from, w.to, grain);
  const buckets = starts.length;
  return opts.perSource === false
    ? buckets
    : buckets * Math.max(1, params.sources.length);
}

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
  /** Formats the server can make now, so the web never offers one it cannot get. */
  formats: ReportFormat[];
  /** Days a report file is kept (`report_retention_days`), for the "Files are kept for N days" note. */
  retentionDays: number;
}

export interface ReportRunDto {
  id: string;
  siteId: string;
  template: ReportTemplateId;
  params: ReportParams;
  format: ReportFormat;
  status: ReportRunStatus;
  error: string | null;
  /** The requesting user's id. */
  requestedBy: string;
  /** Display name of the requester (joined from `app_user`). A user's runs are deleted with the user (ON DELETE CASCADE), so this is null only if the join finds no name. */
  requestedByName: string | null;
  requestedAt: string;
  /** When the runner picked the run up; null while queued. */
  startedAt: string | null;
  finishedAt: string | null;
  fileName: string | null;
  fileSize: number | null;
}

const Cell = /* @__PURE__ */ z.union([
  z.string().max(1000),
  z.number().finite(),
  z.null(),
]);
const Table = /* @__PURE__ */ z.object({
  headers: /* @__PURE__ */ z.array(/* @__PURE__ */ z.string().max(200)).max(60),
  rows: /* @__PURE__ */ z
    .array(/* @__PURE__ */ z.array(Cell).max(60))
    .max(REPORT_MAX_RUN_ROWS),
  /** Filled in by hand: the files keep the table on one page, with tall rows and wide empty columns. */
  writeIn: /* @__PURE__ */ z.boolean().optional(),
});

/** Chart of a report document (mirrors the web `ReportChart`). */
export const ReportChartSchema = /* @__PURE__ */ z.discriminatedUnion("kind", [
  /* @__PURE__ */ z.object({
    kind: /* @__PURE__ */ z.enum(["bar", "line", "stackedBar"]),
    categories: /* @__PURE__ */ z
      .array(/* @__PURE__ */ z.string().max(100))
      .max(2000),
    series: /* @__PURE__ */ z
      .array(
        /* @__PURE__ */ z.object({
          name: /* @__PURE__ */ z.string().max(200),
          data: /* @__PURE__ */ z
            .array(/* @__PURE__ */ z.number().finite().nullable())
            .max(2000),
          color: /* @__PURE__ */ z.string().max(32).optional(),
        }),
      )
      .max(50),
    /** Axis name. */
    yName: /* @__PURE__ */ z.string().max(100),
    unit: /* @__PURE__ */ z.string().max(32).optional(),
    limit: /* @__PURE__ */ z
      .object({
        value: /* @__PURE__ */ z.number().finite(),
        label: /* @__PURE__ */ z.string().max(100),
      })
      .optional(),
    legend: /* @__PURE__ */ z.boolean().optional(),
  }),
  /* @__PURE__ */ z.object({
    kind: /* @__PURE__ */ z.literal("hbar"),
    categories: /* @__PURE__ */ z
      .array(/* @__PURE__ */ z.string().max(200))
      .max(2000),
    values: /* @__PURE__ */ z
      .array(/* @__PURE__ */ z.number().finite())
      .max(2000),
    unit: /* @__PURE__ */ z.string().max(32),
  }),
]);
export type ReportChart = z.infer<typeof ReportChartSchema>;

/**
 * The model a template produces and every renderer (screen, CSV, XLSX, PDF) consumes; it mirrors the web
 * `ReportView` so one model feeds all of them. `columns`/`rows` are the first-cut flat table, kept optional
 * for compatibility; new code reads `table`.
 */
export const ReportModelSchema = /* @__PURE__ */ z.object({
  title: /* @__PURE__ */ z.string().max(200),
  /** One line shown above the subtitle, such as why a commissioning report is incomplete. */
  banner: /* @__PURE__ */ z.string().max(500).optional(),
  subtitle: /* @__PURE__ */ z.string().max(500),
  generatedAt: /* @__PURE__ */ z.string().min(10).max(40),
  generatedBy: /* @__PURE__ */ z.string().max(200),
  meta: /* @__PURE__ */ z.object({
    siteName: /* @__PURE__ */ z.string().max(200),
    sourcesText: /* @__PURE__ */ z.string().max(1000),
    periodText: /* @__PURE__ */ z.string().max(200),
    /** A line printed under the period (days from midnight while the dashboards count from the day start). */
    periodNote: /* @__PURE__ */ z.string().max(200).optional(),
    rollupText: /* @__PURE__ */ z.string().max(100),
  }),
  /** Labels of the meta lines when "Site", "Sources", "Period" and "Rollup" do not fit the report (commissioning). */
  metaLabels: /* @__PURE__ */ z
    .object({
      site: /* @__PURE__ */ z.string().max(40),
      sources: /* @__PURE__ */ z.string().max(40),
      period: /* @__PURE__ */ z.string().max(40),
      rollup: /* @__PURE__ */ z.string().max(40),
    })
    .optional(),
  kpis: /* @__PURE__ */ z
    .array(
      /* @__PURE__ */ z.object({
        label: /* @__PURE__ */ z.string().max(100),
        value: /* @__PURE__ */ z.string().max(100),
        unit: /* @__PURE__ */ z.string().max(32),
        note: /* @__PURE__ */ z.string().max(300).nullable().optional(),
      }),
    )
    .max(12),
  chart: ReportChartSchema,
  table: /* @__PURE__ */ Table.extend({
    totalRow: /* @__PURE__ */ z.array(Cell).max(60).optional(),
    /** Index of a percentage column (cells stay numbers; the screen shows them as shares). */
    shareCol: /* @__PURE__ */ z.number().int().min(0).max(59).optional(),
  }),
  subTables: /* @__PURE__ */ z
    .array(
      /* @__PURE__ */ Table.extend({
        title: /* @__PURE__ */ z.string().max(200),
      }),
    )
    .max(10),
  /** Data-quality notes; incomplete data is flagged, never filled. */
  notes: /* @__PURE__ */ z.array(/* @__PURE__ */ z.string().max(500)).max(500),
  /** First-cut flat table (B5.0), optional. */
  columns: /* @__PURE__ */ z
    .array(
      /* @__PURE__ */ z.object({
        key: /* @__PURE__ */ z.string().max(64),
        label: /* @__PURE__ */ z.string().max(200),
        unit: /* @__PURE__ */ z.string().max(32).optional(),
        align: /* @__PURE__ */ z.enum(["left", "right"]).optional(),
      }),
    )
    .max(60)
    .optional(),
  rows: /* @__PURE__ */ z
    .array(/* @__PURE__ */ z.array(Cell).max(60))
    .max(REPORT_MAX_RUN_ROWS)
    .optional(),
});
export type ReportModel = z.infer<typeof ReportModelSchema>;
