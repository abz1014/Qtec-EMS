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
  kind: csv(/* @__PURE__ */ z.enum(ALARM_KINDS)).optional(),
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

/** SSE frames of GET /live for alarms. */
export interface AlarmFrame {
  type: "alarm";
  /** pickup, dropout, ack, shelve, ... of the instance in `alarm`. */
  transition: AlarmTransitionKind;
  alarm: AlarmDto & AlarmExtremeFields;
}
export interface AlarmCountsFrame {
  type: "alarm_counts";
  counts: AlarmCountsDto;
}

export const ALARM_VIEW_SCHEMA_VERSION = 1 as const;

/** A saved alarm view (library kind `alarm_view`): a named filter of the alarm list. */
export const AlarmViewDocSchema = /* @__PURE__ */ z.object({
  schemaVersion: /* @__PURE__ */ z.literal(ALARM_VIEW_SCHEMA_VERSION),
  view: /* @__PURE__ */ z.enum(ALARM_VIEWS).default("active"),
  priority: /* @__PURE__ */ z
    .array(/* @__PURE__ */ z.enum(ALARM_PRIORITIES_V2))
    .max(4)
    .default([]),
  category: /* @__PURE__ */ z
    .array(/* @__PURE__ */ z.enum(ALARM_CATEGORIES))
    .max(6)
    .default([]),
  kind: /* @__PURE__ */ z
    .array(/* @__PURE__ */ z.enum(ALARM_KINDS))
    .max(10)
    .default([]),
  deviceIds: /* @__PURE__ */ z
    .array(/* @__PURE__ */ z.string().min(1).max(64))
    .max(50)
    .default([]),
  nodeId: /* @__PURE__ */ z.string().min(1).max(64).nullable().default(null),
  q: /* @__PURE__ */ z.string().trim().max(200).default(""),
  shelved: /* @__PURE__ */ z
    .enum(["include", "only", "exclude"])
    .default("exclude"),
});
export type AlarmViewDoc = z.infer<typeof AlarmViewDocSchema>;
