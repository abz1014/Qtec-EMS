/**
 * Alarms-lite (Phase A+ W5). Limit rules are stored per site (optionally scoped to a hierarchy
 * node) and evaluated by the API on live data. No meter or load names are built in: a rule applies
 * to every device of its scope, and `null` rule parameters fall back to the device template values.
 */
import { z } from "zod";

export const ALARM_KINDS = [
  "voltage_ln",
  "frequency",
  "power_factor",
  "demand_mdi",
  "comm_loss",
] as const;
export type AlarmKind = (typeof ALARM_KINDS)[number];

export const ALARM_PRIORITIES = ["high", "medium", "low"] as const;
export type AlarmPriority = (typeof ALARM_PRIORITIES)[number];

export const ALARM_STATES = ["active", "cleared"] as const;
export type AlarmState = (typeof ALARM_STATES)[number];

/** Which way a limit was crossed. comm_loss uses "lost". */
export type AlarmDirection = "low" | "high" | "lost";

/** Parameter names (all numbers or null = "use the template/default") per rule kind. */
export const ALARM_PARAMS: Record<AlarmKind, readonly string[]> = {
  voltage_ln: ["nominalV", "tolPct"],
  frequency: ["nominalHz", "tolHz"],
  power_factor: ["min"],
  demand_mdi: ["pct"],
  comm_loss: [],
};

export interface AlarmKindInfo {
  label: string;
  /** Unit of the measured value ("" for none). */
  unit: string;
}
export const ALARM_KIND_INFO: Record<AlarmKind, AlarmKindInfo> = {
  voltage_ln: { label: "Phase voltage", unit: "V" },
  frequency: { label: "Frequency", unit: "Hz" },
  power_factor: { label: "Power factor", unit: "" },
  demand_mdi: { label: "Demand vs contract MDI", unit: "%" },
  comm_loss: { label: "Communication loss", unit: "" },
};

/** Defaults used when a rule leaves a parameter empty and the template does not declare one. */
export const ALARM_FALLBACKS = {
  nominalV: 230,
  tolPct: 10,
  nominalHz: 50,
  tolHz: 0.5,
  pfMin: 0.9,
  mdiPct: 90,
} as const;

/** Hysteresis: a cleared value must be this far inside the limit (stops flapping at the edge). */
export const ALARM_HYSTERESIS = {
  /** Share of nominal volts. */
  voltagePct: 1,
  hz: 0.05,
  pf: 0.02,
  /** Percentage points of the MDI. */
  mdiPoints: 2,
} as const;

export const RULE_DELAY_MAX_S = 3600;

export interface AlarmRule {
  id: string;
  siteId: string;
  kind: AlarmKind;
  /** Hierarchy node the rule is limited to (its devices and below); null = the whole site. */
  scopeNodeId: string | null;
  enabled: boolean;
  priority: AlarmPriority;
  params: Record<string, number | null>;
  /** The condition must hold this long before an alarm is raised. */
  raiseDelayS: number;
  /** The value must stay back inside the limits this long before the alarm clears. */
  clearDelayS: number;
  updatedAt: string;
}

export interface AlarmRulesResponse {
  siteId: string;
  rules: AlarmRule[];
}

const priorityEnum = /* @__PURE__ */ z.enum(ALARM_PRIORITIES);
const kindEnum = /* @__PURE__ */ z.enum(ALARM_KINDS);
const delay = /* @__PURE__ */ z.number().int().min(0).max(RULE_DELAY_MAX_S);
const paramValue = /* @__PURE__ */ z.number().finite().nullable();

const NODE_ID = /^[A-Za-z0-9_.-]{1,64}$/;

/** POST /alarms/rules body. */
export const AlarmRuleCreateSchema = /* @__PURE__ */ z
  .object({
    siteId: /* @__PURE__ */ z.string().regex(NODE_ID).optional(),
    kind: kindEnum,
    scopeNodeId: /* @__PURE__ */ z.string().regex(NODE_ID).nullable().optional(),
    enabled: /* @__PURE__ */ z.boolean().optional(),
    priority: priorityEnum,
    params: /* @__PURE__ */ z.record(/* @__PURE__ */ z.string(), paramValue).optional(),
    raiseDelayS: /* @__PURE__ */ delay.optional(),
    clearDelayS: /* @__PURE__ */ delay.optional(),
  })
  .strict();
export type AlarmRuleCreate = z.infer<typeof AlarmRuleCreateSchema>;

/** PUT /alarms/rules/:id body (kind and scope are fixed once created). */
export const AlarmRuleUpdateSchema = /* @__PURE__ */ z
  .object({
    enabled: /* @__PURE__ */ z.boolean().optional(),
    priority: /* @__PURE__ */ priorityEnum.optional(),
    params: /* @__PURE__ */ z.record(/* @__PURE__ */ z.string(), paramValue).optional(),
    raiseDelayS: /* @__PURE__ */ delay.optional(),
    clearDelayS: /* @__PURE__ */ delay.optional(),
  })
  .strict();
export type AlarmRuleUpdate = z.infer<typeof AlarmRuleUpdateSchema>;

/**
 * Checks and normalises the parameters of a rule: only the kind's own names, every one present
 * (missing = null), values in a sensible range. Returns an error text, or the clean object.
 */
export function normalizeRuleParams(
  kind: AlarmKind,
  params: Record<string, number | null> | undefined,
): { ok: true; params: Record<string, number | null> } | { ok: false; error: string } {
  const names = ALARM_PARAMS[kind];
  const input = params ?? {};
  for (const k of Object.keys(input)) {
    if (!names.includes(k)) return { ok: false, error: `"${k}" is not a parameter of ${kind}` };
  }
  const out: Record<string, number | null> = {};
  for (const k of names) out[k] = input[k] ?? null;
  const range = (k: string, lo: number, hi: number, label: string) => {
    const v = out[k];
    if (v !== null && v !== undefined && !(v > lo && v <= hi))
      return `${label} must be above ${lo} and at most ${hi}`;
    return null;
  };
  const err =
    range("nominalV", 0, 100_000, "Nominal voltage") ??
    range("tolPct", 0, 50, "Voltage tolerance (%)") ??
    range("nominalHz", 0, 1000, "Nominal frequency") ??
    range("tolHz", 0, 20, "Frequency tolerance (Hz)") ??
    range("min", 0, 1, "Minimum power factor") ??
    range("pct", 0, 1000, "Share of the contract MDI (%)");
  return err ? { ok: false, error: err } : { ok: true, params: out };
}

/**
 * Default rules of a site (stored the first time its rules are read). Params null = template/fallback.
 * The demand rule is no longer a W5 rule (B2.6w): a new site gets `DEFAULT_DEMAND_RULE_DOC` instead.
 */
export function defaultAlarmRules(): Omit<AlarmRule, "id" | "siteId" | "updatedAt">[] {
  const base = { scopeNodeId: null, enabled: true } as const;
  return [
    {
      ...base,
      kind: "voltage_ln",
      priority: "high",
      params: { nominalV: null, tolPct: null },
      raiseDelayS: 5,
      clearDelayS: 10,
    },
    {
      ...base,
      kind: "frequency",
      priority: "medium",
      params: { nominalHz: null, tolHz: null },
      raiseDelayS: 5,
      clearDelayS: 10,
    },
    {
      ...base,
      kind: "power_factor",
      priority: "low",
      params: { min: null },
      raiseDelayS: 30,
      clearDelayS: 30,
    },
    {
      ...base,
      kind: "comm_loss",
      priority: "high",
      params: {},
      raiseDelayS: 30,
      clearDelayS: 10,
    },
  ];
}

/**
 * The demand rule a new site starts with (a document rule, B2.6w): the whole site, the share of the contract MDI
 * defaults to 90 % (no `warnPct`), no `highPct`. Same delays and priority as the retired W5 default.
 */
export const DEFAULT_DEMAND_RULE_DOC = {
  schemaVersion: 1,
  type: "demand_mdi",
  name: ALARM_KIND_INFO.demand_mdi.label,
  enabled: true,
  category: "energy",
  priority: "medium",
  scope: { kind: "all" },
  delayOnS: 5,
  delayOffS: 30,
} as const;

/** One alarm (an occurrence: Active until it clears). */
export interface AlarmDto {
  id: string;
  siteId: string;
  ruleId: string | null;
  kind: AlarmKind;
  /** The meter; null for the site-wide demand alarm without a total meter. */
  deviceId: string | null;
  priority: AlarmPriority;
  state: AlarmState;
  startedAt: string;
  clearedAt: string | null;
  /** The reading that crossed the limit furthest (lowest for "low", highest for "high"). */
  peakValue: number | null;
  /** The most recent reading while the alarm was active. */
  lastValue: number | null;
  /** The limit that was crossed (null for communication loss). */
  threshold: number | null;
  unit: string;
  tagKey: string | null;
  direction: AlarmDirection;
  /** Extra context, e.g. { phase: "L2", nominal: 230 }. */
  detail: Record<string, unknown>;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  ackNote: string | null;
}

export interface AlarmCounts {
  high: number;
  medium: number;
  low: number;
  /** Active alarms nobody acknowledged yet. */
  unacknowledged: number;
}

/** GET /alarms/active. */
export interface AlarmsActiveResponse {
  siteId: string;
  items: AlarmDto[];
  counts: AlarmCounts;
}

/** GET /alarms/history. */
export interface AlarmHistoryPage {
  items: AlarmDto[];
  nextCursor: string | null;
}

/** POST /alarms/:id/ack body. */
export const AlarmAckSchema = /* @__PURE__ */ z
  .object({ note: /* @__PURE__ */ z.string().trim().max(500).optional() })
  .strict();
export type AlarmAck = z.infer<typeof AlarmAckSchema>;

export const emptyCounts = (): AlarmCounts => ({
  high: 0,
  medium: 0,
  low: 0,
  unacknowledged: 0,
});

export function countAlarms(items: readonly AlarmDto[]): AlarmCounts {
  const c = emptyCounts();
  for (const a of items) {
    if (a.state !== "active") continue;
    c[a.priority] += 1;
    if (!a.acknowledgedAt) c.unacknowledged += 1;
  }
  return c;
}
