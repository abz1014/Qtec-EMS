/**
 * TrendDoc v1 (B3.0 / T1): a saved trend is a JSON document stored as a library item of kind `trend`.
 * Meter-agnostic: a series reads one tag of a device, or of a hierarchy node.
 *
 * Meter-selection rules: a `node` source resolves to that node's total (`isTotal`) meter, never to the sum
 * of its children; the site node resolves to the site total meter. A retired (disabled) device cannot be a
 * live series; its history stays readable. The same ancestor-wins rule applies if a UI offers "all meters":
 * never plot a meter together with an ancestor that already contains it as one summed series.
 */
import { z } from "zod";
import { CompareModeSchema, PeriodPresetSchema } from "./periodSchemas";

export const TREND_SCHEMA_VERSION = 1 as const;
export const TREND_MAX_SERIES = 12;
export const TREND_SERIES_STYLES = ["line", "line+band", "step"] as const;
export type TrendSeriesStyle = (typeof TREND_SERIES_STYLES)[number];
export const TREND_AXES = ["left", "right"] as const;

export const TrendSourceSchema = /* @__PURE__ */ z.discriminatedUnion("kind", [
  /* @__PURE__ */ z.object({
    kind: /* @__PURE__ */ z.literal("device"),
    id: /* @__PURE__ */ z.string().min(1).max(64),
  }),
  /* @__PURE__ */ z.object({
    kind: /* @__PURE__ */ z.literal("node"),
    id: /* @__PURE__ */ z.string().min(1).max(64),
  }),
]);
export type TrendSource = z.infer<typeof TrendSourceSchema>;

export const TrendSeriesSchema = /* @__PURE__ */ z.object({
  source: TrendSourceSchema,
  /** Template tag key, or a virtual key such as `~v_unbalance`. */
  tagKey: /* @__PURE__ */ z.string().min(1).max(64),
  axis: /* @__PURE__ */ z.enum(TREND_AXES).default("left"),
  style: /* @__PURE__ */ z.enum(TREND_SERIES_STYLES).default("line"),
  label: /* @__PURE__ */ z.string().trim().min(1).max(120).optional(),
});
export type TrendSeries = z.infer<typeof TrendSeriesSchema>;

/** A custom time window of a saved trend (period `window`): ISO instants, `from` before `to`. */
export const TrendWindowSchema = /* @__PURE__ */ z
  .object({
    from: /* @__PURE__ */ z.iso.datetime({ offset: true }),
    to: /* @__PURE__ */ z.iso.datetime({ offset: true }),
  })
  .refine((w) => Date.parse(w.from) < Date.parse(w.to), {
    message: "from must be before to",
    path: ["to"],
  });
export type TrendWindow = z.infer<typeof TrendWindowSchema>;

export const TrendDocSchema = /* @__PURE__ */ z
  .object({
    schemaVersion: /* @__PURE__ */ z.literal(TREND_SCHEMA_VERSION),
    series: /* @__PURE__ */ z
      .array(TrendSeriesSchema)
      .min(1)
      .max(TREND_MAX_SERIES),
    /** A preset, or `window` for a custom range stored in `window`. */
    period: /* @__PURE__ */ z
      .union([PeriodPresetSchema, /* @__PURE__ */ z.literal("window")])
      .default("last_24h"),
    window: TrendWindowSchema.optional(),
    compare: CompareModeSchema.default("none"),
    /** Append live ticks (only meaningful for periods up to 6 h). */
    live: /* @__PURE__ */ z.boolean().default(false),
    /** Axis titles, left then right; absent = derived from the series units. */
    yAxes: /* @__PURE__ */ z
      .object({
        left: /* @__PURE__ */ z.string().trim().max(60).optional(),
        right: /* @__PURE__ */ z.string().trim().max(60).optional(),
      })
      .default({}),
    showQuality: /* @__PURE__ */ z.boolean().default(false),
    /** The query of the Trends screen (what the sentence and its options say); `series` stays the plain list of lines. */
    view: /* @__PURE__ */ z.string().max(4000).optional(),
  })
  .strict()
  .refine((d) => d.period !== "window" || d.window !== undefined, {
    message: "window is required when period is window",
    path: ["window"],
  });
export type TrendDoc = z.infer<typeof TrendDocSchema>;

export function parseTrendDoc(input: unknown): TrendDoc {
  return TrendDocSchema.parse(input);
}

/** Alarm drill-down window (T8): 30 minutes before pick-up to 30 minutes after clear. */
export const ALARM_TREND_PAD_MS = 30 * 60_000;

/** Window and marker for "Open trend" on an alarm. `clearedAt` null = still active (window ends at `now`). */
export function alarmTrendWindow(
  startedAt: number,
  clearedAt: number | null,
  now: number,
): { from: number; to: number } {
  const end = clearedAt === null ? now : clearedAt + ALARM_TREND_PAD_MS;
  return { from: startedAt - ALARM_TREND_PAD_MS, to: Math.max(end, startedAt) };
}

/**
 * `GET /trends?series=dev:key[:axis],...&from&to&maxPoints` series list encoding. Node sources use `node:`.
 * Returns null when any entry is malformed or there are more than TREND_MAX_SERIES.
 */
export function parseTrendSeriesParam(
  raw: string,
): { source: TrendSource; tagKey: string; axis: "left" | "right" }[] | null {
  const parts = raw.split(",").filter((s) => s.length > 0);
  if (parts.length === 0 || parts.length > TREND_MAX_SERIES) return null;
  const out: { source: TrendSource; tagKey: string; axis: "left" | "right" }[] =
    [];
  for (const part of parts) {
    const seg = part.split(":");
    let kind: "device" | "node" = "device";
    if (seg[0] === "node" || seg[0] === "dev") {
      kind = seg[0] === "node" ? "node" : "device";
      seg.shift();
    }
    const [id, tagKey, axis] = seg;
    if (!id || !tagKey || seg.length > 3) return null;
    if (axis !== undefined && axis !== "left" && axis !== "right") return null;
    out.push({ source: { kind, id }, tagKey, axis: axis ?? "left" });
  }
  return out;
}

/** One series of `GET /trends`. A missing device/node/tag gives `error: "not_found"` for that series only. */
export interface TrendSeriesResult {
  source: TrendSource;
  tagKey: string;
  axis?: "left" | "right";
  /** The meter actually read (a node resolves to its Total meter); null when unresolved. */
  deviceId?: string | null;
  unit: string | null;
  /** Set on computed (virtual) series. */
  note?: string;
  points: {
    ts: string;
    avg: number | null;
    min: number | null;
    max: number | null;
    nGood: number;
  }[];
  error?: "not_found" | "no_total_meter";
}

export interface TrendBatchResponse {
  resolution: "1m" | "1h" | "1d";
  from: string;
  to: string;
  series: TrendSeriesResult[];
}
