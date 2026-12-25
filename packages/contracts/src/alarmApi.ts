/**
 * Alarm foundation contracts (B1.0 plus the B2.0 scaffold items): list query, counts, transitions,
 * incidents, ack/shelve requests, SSE frames and saved alarm views. Additive to `alarms.ts` (the W5 model
 * stays as is).
 *
 * Extreme values: a voltage alarm keeps the furthest reading from nominal (`extremeValue`) and the phase it
 * occurred on (`extremePhase`), for the ITIC chart and the alarm detail. The DB columns are `extreme_value`
 * and `extreme_phase` on `app.alarm` (migration X0.3). Meter-selection rule for `deviceId` / `nodeId`
 * filters: a node filter matches the node's devices and everything below it, counted once (ancestor wins),
 * and retired meters never contribute to counts.
 */
import { z } from "zod";
import {
  ALARM_KINDS,
  ALARM_PRIORITIES as W5_PRIORITIES,
  type AlarmDto,
} from "./alarms";

/** v2 priorities: the W5 three plus `info` (DB CHECK of migration 0009/0010). `ALARM_PRIORITIES` stays the W5 list. */
export const ALARM_PRIORITIES_V2 = [...W5_PRIORITIES, "info"] as const;
export type AlarmPriorityV2 = (typeof ALARM_PRIORITIES_V2)[number];

/** Rule kinds an alarm can carry: the five W5 kinds plus every v2 rule type and `system` (DB CHECK of `kind`). */
export const ALARM_KINDS_V2 = [
  ...ALARM_KINDS,
  "threshold",
  "rate_of_change",
  "stale",
  "data_health",
  "counter_reset",
  "system",
  "pf_min",
  "derived_threshold",
] as const;
export type AlarmKindV2 = (typeof ALARM_KINDS_V2)[number];

export const ALARM_CATEGORIES = [
  "power_quality",
  "energy",
  "asset",
  "diagnostics",
  "system_health",
  "general",
] as const;
export type AlarmCategory = (typeof ALARM_CATEGORIES)[number];

export const ALARM_VIEWS = [
  "active",
  "unacked",
  "recent",
  "system_health",
  "all",
] as const;
export type AlarmView = (typeof ALARM_VIEWS)[number];

export const ALARM_TRANSITION_KINDS = [
  "pickup",
  "dropout",
  "ack",
  "shelve",
  "unshelve",
  "extreme",
  "suppress",
  "unsuppress",
] as const;
export type AlarmTransitionKind = (typeof ALARM_TRANSITION_KINDS)[number];

export const ALARM_PAGE_SIZES = [10, 25, 50, 100] as const;

/** Phase an extreme value was seen on. `n` = neutral, `avg` = a phase-average tag. */
export const ALARM_EXTREME_PHASES = ["L1", "L2", "L3", "N", "avg"] as const;
export type AlarmExtremePhase = (typeof ALARM_EXTREME_PHASES)[number];

/** Extra fields the redesign adds to an alarm instance. Optional so existing clients keep working. */
export interface AlarmExtremeFields {
  /** Furthest reading from nominal while the alarm was active (the W5 `peakValue` for the same alarm). */
  extremeValue?: number | null;
  extremePhase?: AlarmExtremePhase | null;
  /** Duration of the event in seconds (voltage events: ITIC x axis); null while active. */
  durationS?: number | null;
  /** Magnitude as a percentage of nominal (ITIC y axis). */
  magnitudePct?: number | null;
}

const csv = <T extends z.ZodType>(item: T) =>
  /* @__PURE__ */ z.preprocess(
    (v) => (typeof v === "string" ? (v === "" ? [] : v.split(",")) : v),
    z.array(item).max(50),
  );

/** GET /alarms query (keyset pagination: pass `nextCursor` back as `cursor`). */
export const AlarmListQuerySchema = /* @__PURE__ */ z.object({
  view: /* @__PURE__ */ z.enum(ALARM_VIEWS).default("active"),
  shelved: /* @__PURE__ */ z
    .enum(["include", "only", "exclude"])
    .default("exclude"),
  priority: csv(/* @__PURE__ */ z.enum(ALARM_PRIORITIES_V2)).optional(),
  category: csv(/* @__PURE__ */ z.enum(ALARM_CATEGORIES)).optional(),
  kind: csv(/* @__PURE__ */ z.enum(ALARM_KINDS_V2)).optional(),
  deviceId: csv(/* @__PURE__ */ z.string().min(1).max(64)).optional(),
  nodeId: /* @__PURE__ */ z.string().min(1).max(64).optional(),
  q: /* @__PURE__ */ z.string().trim().max(200).optional(),
  from: /* @__PURE__ */ z.string().min(10).max(40).optional(),
  to: /* @__PURE__ */ z.string().min(10).max(40).optional(),
  cursor: /* @__PURE__ */ z.string().max(200).optional(),
  limit: /* @__PURE__ */ z.coerce
    .number()
    .int()
    .refine(
      (n) => (ALARM_PAGE_SIZES as readonly number[]).includes(n),
      "limit must be 10, 25, 50 or 100",
    )
    .default(25),
});
export type AlarmListQuery = z.infer<typeof AlarmListQuerySchema>;

/** GET /alarms/counts, also pushed over SSE. */
export interface AlarmCountsDto {
  high: number;
  medium: number;
  low: number;
  info: number;
  unacked: number;
  shelved: number;
}

export interface AlarmTransitionDto {
  id: string;
  alarmId: string;
  time: string;
  kind: AlarmTransitionKind;
  value: number | null;
  actorId: string | null;
  actorName: string | null;
  note: string | null;
}

/** GET /alarms/history (transitions, keyset on (time, id)). */
export interface AlarmTransitionPage {
  items: AlarmTransitionDto[];
  nextCursor: string | null;
}

export interface IncidentDto {
  id: string;
  siteId: string;
  signature: string;
  category: AlarmCategory;
  title: string;
  startedAt: string;
  endedAt: string | null;
  /**
   * `endedAt` is not the real end; it is the restart or recheck time, or the first normal reading after a hole in
   * the data (always false on SQL Server).
   */
  endApproximate?: boolean;
  maxPriority: (typeof ALARM_PRIORITIES_V2)[number];
  alarmCount: number;
  deviceCount: number;
}

export interface IncidentDetailDto extends IncidentDto {
  alarmIds: string[];
}

/** POST /alarms/:id/ack body (If-Match carries the revision). */
export const AckRequestSchema = /* @__PURE__ */ z
  .object({ note: /* @__PURE__ */ z.string().trim().max(500).optional() })
  .strict();
export type AckRequest = z.infer<typeof AckRequestSchema>;

/** POST /alarms/ack body. */
export const BulkAckRequestSchema = /* @__PURE__ */ z
  .object({
    ids: /* @__PURE__ */ z
      .array(/* @__PURE__ */ z.string().min(1).max(64))
      .min(1)
      .max(500),
    note: /* @__PURE__ */ z.string().trim().max(500).optional(),
  })
  .strict();
export type BulkAckRequest = z.infer<typeof BulkAckRequestSchema>;

export const SHELVE_MIN_MINUTES = 5;
export const SHELVE_MAX_MINUTES = 1440;

/** POST /alarms/:id/shelve body. A note is required (why the alarm is silenced). */
export const ShelveRequestSchema = /* @__PURE__ */ z
  .object({
    minutes: /* @__PURE__ */ z
      .number()
      .int()
      .min(SHELVE_MIN_MINUTES)
      .max(SHELVE_MAX_MINUTES),
    note: /* @__PURE__ */ z.string().trim().min(1).max(500),
  })
  .strict();
export type ShelveRequest = z.infer<typeof ShelveRequestSchema>;

/** Level of a threshold alarm (DB column `level`): `""` for rules without levels (comm loss, stale, PF, rate of change, system). Demand: warn = `hi`, high = `hihi`. */
export const ALARM_LEVELS = ["", "hihi", "hi", "lo", "lolo"] as const;
export type AlarmLevel = (typeof ALARM_LEVELS)[number];

/** ISA-18.2-lite state of an alarm instance (AD-B3). `normal` = cleared and acknowledged. */
export const ALARM_ACK_STATES = [
  "active_unacked",
  "active_acked",
  "rtn_unacked",
  "normal",
] as const;
export type AlarmAckState = (typeof ALARM_ACK_STATES)[number];

/**
 * v2 fields of an alarm instance (B1.10). Every field is always present in `GET /alarms` responses and in
 * `alarm` SSE frames, with one exception: `revision` is `null` in frames (the row is written behind the frame,
 * so the frame cannot know it; read the alarm, or its list, before acknowledging with If-Match).
 */
export interface AlarmV2Fields {
  /** Threshold level; `""` when the rule has no levels. */
  level: AlarmLevel;
  category: AlarmCategory;
  /** Rule name at pick-up time (system rules: the built-in name). */
  ruleName: string;
  /** Rule type (`threshold`, `rate_of_change`, `stale`, `comm_loss`, `data_health`, `counter_reset`, `demand_mdi`, `pf_min`, `derived_threshold`, `system`) or the W5 kind. Same value as `kind`. */
  ruleType: string;
  ackState: AlarmAckState;
  /** Last pick-up of this occurrence (equals `startedAt` unless re-armed). */
  lastPickupAt: string;
  /** Pick-ups of this alarm (rule, meter and level) so far, re-arms included (AD-B3). */
  occurrences: number;
  deviceName: string | null;
  /** Hierarchy path of the meter as names, e.g. "Site / Line 1 / Feeder 3"; null when the meter is not placed. */
  nodePath: string | null;
  /** Only the most severe active level of a rule and meter is highlighted. */
  highlighted: boolean;
  shelvedUntil: string | null;
  shelvedBy: string | null;
  shelveNote: string | null;
  suppressed: boolean;
  chattering: boolean;
  incidentId: string | null;
  /** Optimistic-lock revision for If-Match; `null` in SSE frames. */
  revision: number | null;
}

/**
 * The alarm shape of the v2 API (`GET /alarms`, `GET /alarms/:id`, the `alarm` SSE frame, ack results). It is the
 * W5 `AlarmDto` with a wider `priority` (adds `info`) and `kind` (rule type), plus the extreme and v2 fields.
 * `peakValue` equals `extremeValue`; `threshold` is the setpoint that was crossed.
 */
export type AlarmV2Dto = Omit<AlarmDto, "priority" | "kind"> &
  AlarmExtremeFields &
  AlarmV2Fields & { priority: AlarmPriorityV2; kind: string };

/** SSE frames of GET /live for alarms. */
export interface AlarmFrame {
  type: "alarm";
  /** pickup, dropout, ack, shelve, ... of the instance in `alarm`; `update` = the instance changed without a transition (priority edit, highlight moved to or from a sibling level). */
  transition: AlarmTransitionKind | "update";
  alarm: ((AlarmDto & AlarmExtremeFields) | AlarmV2Dto) & AlarmFrameSilence;
}
/** Silencing state of the instance in a frame (AD-B3): a shelve end (ISO) that is still in the future, or suppressed by a parent alarm. Present in v2 frames; optional for W5 shapes. */
export interface AlarmFrameSilence {
  shelvedUntil?: string | null;
  suppressed?: boolean;
}
export interface AlarmCountsFrame {
  type: "alarm_counts";
  counts: AlarmCountsDto;
}
/** SSE frame `incident`: an incident opened, grew or closed. */
export interface IncidentFrame {
  type: "incident";
  incident: IncidentDto;
}

/** GET /alarms (keyset: pass `nextCursor` back as `cursor`). `counts` are the header counters (AD-B3). */
export interface AlarmListResponse {
  items: AlarmV2Dto[];
  nextCursor: string | null;
  counts: AlarmCountsDto;
}

/** Summary of the rule behind an alarm (null for a deleted rule). */
export interface AlarmRuleSummaryDto {
  id: string;
  name: string;
  type: string;
  priority: AlarmPriorityV2;
  enabled: boolean;
  builtIn: boolean;
}

/** GET /alarms/:id: the instance, its last 100 transitions (newest first), the rule and the incident. */
export interface AlarmDetailDto {
  alarm: AlarmV2Dto;
  transitions: AlarmTransitionDto[];
  rule: AlarmRuleSummaryDto | null;
  incident: IncidentDto | null;
}

export type AlarmAckOutcomeKind = "ok" | "already" | "conflict" | "not_found";
export interface AlarmAckResult {
  id: string;
  outcome: AlarmAckOutcomeKind;
  /** Set when `outcome` is `conflict`. */
  currentRevision?: number;
  alarm?: AlarmV2Dto;
}
/** POST /alarms/ack response. `acked` counts `ok` results. */
export interface BulkAckResponse {
  acked: number;
  results: AlarmAckResult[];
}

/** GET /incidents. */
export interface IncidentListResponse {
  items: IncidentDto[];
  nextCursor: string | null;
}

/** GET /incidents/:id/alarms (keyset: pass `nextCursor` back as `cursor`; the alarm list's cursor). */
export interface IncidentAlarmsResponse {
  items: AlarmV2Dto[];
  nextCursor: string | null;
}

/** A rule in the v2 rules API (`GET /alarms/rules?include=all`, `GET /alarms/rules/:id`). */
export interface AlarmRuleV2Dto {
  /** Uuid; system rules use their built-in key (for example `sys.comm_lost`). */
  id: string;
  siteId: string;
  name: string;
  /** Rule type; W5 rules keep their kind (`voltage_ln` ...). */
  type: string;
  category: AlarmCategory;
  enabled: boolean;
  priority: AlarmPriorityV2;
  scopeNodeId: string | null;
  /** The rule document (`schemaVersion` 1). W5 rules get one synthesised from their parameters. */
  doc: Record<string, unknown>;
  /** Optimistic-lock revision (`If-Match`); built-in rules without an override are 0. */
  revision: number;
  /** Built-in rule: only `enabled` and `priority` can change. */
  builtIn: boolean;
  /** A W5 rule (no stored document). */
  legacy: boolean;
  updatedAt: string | null;
  /**
   * Present while the engine cannot evaluate the rule because no meter resolves (a demand rule with no incomer, or a
   * pinned meter that is retired, moved or gone). The same text is the message of the rule_unresolved alarm.
   */
  unresolvedReason?: string;
}
export interface AlarmRulesV2Response {
  siteId: string;
  rules: AlarmRuleV2Dto[];
}

/** Window of a rule preview: the last 7 days (the cap), ending at `to` (default: now). */
export const RULE_PREVIEW_DAYS = 7;
/** Rule types `POST /alarms/rules/preview` can dry-run; every other type is a 422. */
export const RULE_PREVIEW_TYPES = ["threshold", "derived_threshold", "pf_min", "demand_mdi"] as const;

/** One meter's share of a rule preview (only meters with at least one pick-up are listed). */
export interface AlarmRulePreviewDevice {
  deviceId: string;
  deviceName: string | null;
  /** Pick-ups the rule would have raised on this meter in the window (every level counts on its own). */
  count: number;
}

/**
 * POST /alarms/rules/preview: a dry run of a rule document over the last 7 days of 1-minute min/max history.
 * `count` is the sum of `perDevice[].count`; `perDevice` is sorted by count (most first), then by id. A demand
 * rule reports on its first incomer (like its alarms). `from` and `to` are ISO times (to - from = 7 days).
 */
export interface AlarmRulePreviewDto {
  count: number;
  perDevice: AlarmRulePreviewDevice[];
  from: string;
  to: string;
  /** Meters the rule was evaluated over (demand: the incomers that are summed). */
  devicesEvaluated: number;
  /** Always true: the numbers are an estimate from 1-minute min/max history, not the live engine. */
  estimate: true;
  /** What the estimate leaves out, in one sentence. */
  approximations: string;
}

/**
 * Where a demand (MDI) rule reads its kW. `sum` (the default, also when the field is absent): every incomer (Total
 * meter of a supply, transformer or the node) covering the rule's node is summed, an ancestor and its descendants
 * counted once, retired meters left out. `meter`: that one meter only; it must exist, belong to the rule's site, not
 * be retired and sit under the rule's node (400 otherwise). If it is retired or moved later the rule raises
 * `rule_unresolved` and does not fall back to the sum.
 */
export const DemandSourceSchema = /* @__PURE__ */ z.discriminatedUnion("mode", [
  /* @__PURE__ */ z.object({ mode: /* @__PURE__ */ z.literal("sum") }).strict(),
  /* @__PURE__ */ z
    .object({
      mode: /* @__PURE__ */ z.literal("meter"),
      deviceId: /* @__PURE__ */ z.string().min(1).max(64),
    })
    .strict(),
]);
export type DemandSource = z.infer<typeof DemandSourceSchema>;

/**
 * PATCH /alarms/rules/:id body: the only fields that change a built-in rule; also valid for user rules.
 * `source` applies to demand_mdi rule documents only.
 */
export const AlarmRulePatchSchema = /* @__PURE__ */ z
  .object({
    enabled: /* @__PURE__ */ z.boolean().optional(),
    priority: /* @__PURE__ */ z.enum(ALARM_PRIORITIES_V2).optional(),
    source: DemandSourceSchema.optional(),
  })
  .strict()
  .refine(
    (v) => v.enabled !== undefined || v.priority !== undefined || v.source !== undefined,
    "enabled, priority or source is required",
  );
export type AlarmRulePatch = z.infer<typeof AlarmRulePatchSchema>;

export const ALARM_VIEW_SCHEMA_VERSION = 1 as const;
export const ALARM_VIEW_PERIODS = ["last_24h", "last_7d", "this_week", "last_30d", "this_month", "all"] as const;

/** A saved alarm view (library kind `alarm_view`): a named filter of the alarm list. */
export const AlarmViewDocSchema = /* @__PURE__ */ z.object({
  schemaVersion: /* @__PURE__ */ z.literal(ALARM_VIEW_SCHEMA_VERSION),
  /** Required (no default): the discriminating field, so a doc of another kind never validates as an alarm view. */
  view: /* @__PURE__ */ z.enum(ALARM_VIEWS),
  priority: /* @__PURE__ */ z
    .array(/* @__PURE__ */ z.enum(ALARM_PRIORITIES_V2))
    .max(4)
    .default([]),
  category: /* @__PURE__ */ z
    .array(/* @__PURE__ */ z.enum(ALARM_CATEGORIES))
    .max(6)
    .default([]),
  kind: /* @__PURE__ */ z
    .array(/* @__PURE__ */ z.enum(ALARM_KINDS_V2))
    .max(10)
    .default([]),
  deviceIds: /* @__PURE__ */ z
    .array(/* @__PURE__ */ z.string().min(1).max(64))
    .max(50)
    .default([]),
  nodeId: /* @__PURE__ */ z.string().min(1).max(64).nullable().default(null),
  q: /* @__PURE__ */ z.string().trim().max(200).default(""),
  /** History period of the toolbar (ids as `HISTORY_PERIODS` in the web alarm model). */
  period: /* @__PURE__ */ z.enum(ALARM_VIEW_PERIODS).default("last_30d"),
  pageSize: /* @__PURE__ */ z.number().int().min(10).max(100).optional(),
  shelved: /* @__PURE__ */ z
    .enum(["include", "only", "exclude"])
    .default("exclude"),
}).strict();
export type AlarmViewDoc = z.infer<typeof AlarmViewDocSchema>;

// ------------------------------------------------------------------------------------------- rule documents

const RULE_ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const rulePriority = /* @__PURE__ */ z.enum(ALARM_PRIORITIES_V2);
const ruleDelay = /* @__PURE__ */ z.number().int().min(0).max(3600);
const ruleTag = /* @__PURE__ */ z.string().min(1).max(64);
const ruleNum = /* @__PURE__ */ z.number().finite();

export const RuleScopeSchema = /* @__PURE__ */ z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }).strict(),
  z
    .object({
      kind: z.literal("devices"),
      ids: z.array(z.string().regex(RULE_ID_RE)).min(1).max(500),
    })
    .strict(),
  z
    .object({
      kind: z.literal("node"),
      id: z.string().regex(RULE_ID_RE),
      includeDescendants: z.boolean().default(true),
    })
    .strict(),
]);
export type RuleScope = z.infer<typeof RuleScopeSchema>;

const ruleDeadband = /* @__PURE__ */ z
  .object({
    abs: ruleNum.nonnegative().optional(),
    pct: ruleNum.nonnegative().max(100).optional(),
  })
  .strict()
  .refine(
    (d) => !(d.abs !== undefined && d.pct !== undefined),
    "use abs or pct, not both",
  );
const ruleLevel = /* @__PURE__ */ z
  .object({ setpoint: ruleNum, priority: rulePriority })
  .strict();
const ruleLevels = /* @__PURE__ */ z
  .object({
    hihi: ruleLevel.optional(),
    hi: ruleLevel.optional(),
    lo: ruleLevel.optional(),
    lolo: ruleLevel.optional(),
  })
  .strict()
  .refine(
    (l) => Object.values(l).some((v) => v !== undefined),
    "at least one level is required",
  );

const ruleCommon = {
  schemaVersion: /* @__PURE__ */ z.literal(1).default(1),
  id: /* @__PURE__ */ z.string().max(64).optional(),
  siteId: /* @__PURE__ */ z.string().regex(RULE_ID_RE).optional(),
  name: /* @__PURE__ */ z.string().trim().min(1).max(120),
  enabled: /* @__PURE__ */ z.boolean().default(true),
  category: /* @__PURE__ */ z.enum(ALARM_CATEGORIES).optional(),
  priority: rulePriority,
  scope: RuleScopeSchema.default({ kind: "all" }),
  delayOnS: ruleDelay.default(0),
  delayOffS: ruleDelay.default(0),
  notes: /* @__PURE__ */ z.string().trim().max(500).optional(),
};

/** The rule types a user can create (the built-in `system` type is in code only). */
export const RULE_DOC_TYPES = [
  "threshold",
  "rate_of_change",
  "stale",
  "comm_loss",
  "data_health",
  "counter_reset",
  "demand_mdi",
  "pf_min",
  "derived_threshold",
] as const;
export type RuleDocType = (typeof RULE_DOC_TYPES)[number];

export const AlarmRuleDocSchema = /* @__PURE__ */ z.discriminatedUnion("type", [
  z
    .object({
      ...ruleCommon,
      type: z.literal("threshold"),
      tagKey: ruleTag,
      phaseTagKeys: z.array(ruleTag).max(6).optional(),
      levels: ruleLevels,
      deadband: ruleDeadband.optional(),
      nominal: ruleNum.optional(),
      unit: z.string().max(16).optional(),
    })
    .strict(),
  z
    .object({
      ...ruleCommon,
      type: z.literal("rate_of_change"),
      tagKey: ruleTag,
      delta: ruleNum.positive(),
      windowS: z.number().int().min(1).max(600),
      direction: z.enum(["rise", "fall", "both"]),
      unit: z.string().max(16).optional(),
    })
    .strict(),
  z
    .object({
      ...ruleCommon,
      type: z.literal("stale"),
      tagKey: ruleTag,
      maxAgeS: z.number().int().min(6).max(86400),
    })
    .strict(),
  z.object({ ...ruleCommon, type: z.literal("comm_loss") }).strict(),
  z
    .object({
      ...ruleCommon,
      type: z.literal("data_health"),
      minPct: ruleNum.min(1).max(100),
      windowMin: z.number().int().min(5).max(1440).default(60),
    })
    .strict(),
  z.object({ ...ruleCommon, type: z.literal("counter_reset") }).strict(),
  z
    .object({
      ...ruleCommon,
      type: z.literal("demand_mdi"),
      /** Default: sum of every covering incomer. */
      source: DemandSourceSchema.optional(),
      tagKey: ruleTag.optional(),
      warnPct: ruleNum.min(1).max(1000).optional(),
      highPct: ruleNum.min(1).max(1000).optional(),
      warnPriority: rulePriority.optional(),
      highPriority: rulePriority.optional(),
    })
    .strict(),
  z
    .object({
      ...ruleCommon,
      type: z.literal("pf_min"),
      min: ruleNum.gt(0).max(1),
      lagOnly: z.boolean().default(true),
      minLoadKw: ruleNum.nonnegative().optional(),
      deadband: ruleDeadband.optional(),
    })
    .strict(),
  z
    .object({
      ...ruleCommon,
      type: z.literal("derived_threshold"),
      metric: z.enum(["v_unbalance", "i_unbalance", "i_load_pct_max"]),
      levels: ruleLevels,
      deadband: ruleDeadband.optional(),
      unit: z.string().max(16).optional(),
    })
    .strict(),
]);
export type AlarmRuleDoc = z.infer<typeof AlarmRuleDocSchema>;

/** Default category of a rule type (plan rev 3 section 4.1.1). */
export function defaultRuleCategory(t: RuleDocType): AlarmCategory {
  switch (t) {
    case "stale":
    case "comm_loss":
    case "data_health":
      return "system_health";
    case "counter_reset":
      return "diagnostics";
    case "demand_mdi":
      return "energy";
    default:
      return "power_quality";
  }
}
