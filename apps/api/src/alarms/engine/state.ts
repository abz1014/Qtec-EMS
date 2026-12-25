/**
 * Alarm engine core types (B1.7). Pure: no Nest, DB or I/O. Times are epoch milliseconds passed in by the
 * caller; the engine never reads a clock. Rule documents mirror Plan B rev 3 section 4.1.1; scope is already
 * resolved to a device list by the host (`deviceIds`).
 */
import type { AlarmCategory, AlarmTransitionKind } from '@qtech-ems/contracts';

export type EnginePriority = 'high' | 'medium' | 'low' | 'info';
export const PRIORITY_ORDER: Record<EnginePriority, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
};
export const maxPriority = (a: EnginePriority, b: EnginePriority): EnginePriority =>
  PRIORITY_ORDER[a] >= PRIORITY_ORDER[b] ? a : b;

/** AD-B3 states. `normal` = not active and acknowledged. */
export type AlarmStateName = 'normal' | 'active_unacked' | 'active_acked' | 'rtn_unacked';
export const isActiveState = (s: AlarmStateName): boolean =>
  s === 'active_unacked' || s === 'active_acked';

export type RuleType =
  | 'threshold'
  | 'rate_of_change'
  | 'stale'
  | 'comm_loss'
  | 'data_health'
  | 'counter_reset'
  | 'system'
  | 'demand_mdi'
  | 'pf_min'
  | 'derived_threshold';

export type ThresholdLevelKey = 'hihi' | 'hi' | 'lo' | 'lolo';
export interface LevelCfg {
  setpoint: number;
  priority: EnginePriority;
}
export type ThresholdLevels = Partial<Record<ThresholdLevelKey, LevelCfg>>;
export interface Deadband {
  abs?: number;
  pct?: number;
}

/** meter -> level -> the user alarms (engine instance keys) a built-in level is left to. */
export type MutedLevels = ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>;

export interface RuleBase {
  id: string;
  name: string;
  enabled: boolean;
  category: AlarmCategory;
  priority: EnginePriority;
  siteId: string;
  /** Scope already resolved through the hierarchy (retired and non-metered nodes excluded by the host). */
  deviceIds: readonly string[];
  delayOnS: number;
  delayOffS: number;
  /** Replay copies only: whether the rule's own delays are set (the replay's `delayOnS` can be 0 for a set delay). */
  delayed?: { on: boolean; off: boolean };
  /** Built-in rule (priority and enabled are the only editable parts). */
  builtIn?: boolean;
  /**
   * N-12: a warning (`lo`/`hi`/`warn`) and an alarm (`lolo`/`hihi`/`high`) level of one limit. Only one of the
   * two is ever active: while the alarm level is on, the warning is not.
   */
  twoLevel?: boolean;
  /** An active alarm of a level the rule no longer has is ended (a limit or the rule changed under it). */
  sweepLevels?: boolean;
  /** Alarm text per level (the rule name where a level has none). */
  levelNames?: Readonly<Record<string, string>>;
  /** Per device, the levels a user's own rule already reports at the very same limit. */
  muted?: MutedLevels;
  /** The same, for a threshold rule with phases while it reads `tagKey` because no phase is good. */
  mutedFallback?: MutedLevels;
}

export interface ThresholdRule extends RuleBase {
  type: 'threshold';
  tagKey: string;
  /** Evaluate each of these tags; the one furthest outside decides. `tagKey` is the fallback. */
  phaseTagKeys?: readonly string[];
  levels: ThresholdLevels;
  deadband?: Deadband;
  /** Nominal value, used for incident titles ("0.86 x nominal"). */
  nominal?: number;
  unit?: string;
}
export interface RocRule extends RuleBase {
  type: 'rate_of_change';
  tagKey: string;
  delta: number;
  windowS: number;
  direction: 'rise' | 'fall' | 'both';
  unit?: string;
}
export interface StaleRule extends RuleBase {
  type: 'stale';
  /** A tag key or `*` (newest value of the device). */
  tagKey: string;
  maxAgeS: number;
}
export interface CommRule extends RuleBase {
  type: 'comm_loss';
}
export interface DataHealthRule extends RuleBase {
  type: 'data_health';
  minPct: number;
  windowMin: number;
}
export interface CounterResetRule extends RuleBase {
  type: 'counter_reset';
}
export type SystemCheck =
  | 'upstream_down'
  | 'engine_paused'
  | 'collector_restart'
  | 'collector_stop'
  | 'write_failures'
  | 'chattering'
  | 'rule_unresolved'
  | 'demand_peak_reset'
  | 'line_down'
  | 'line_gap'
  | 'partial_read'
  | 'energy_held';
export interface SystemRule extends RuleBase {
  type: 'system';
  check: SystemCheck;
}
export interface DemandMdiRule extends RuleBase {
  type: 'demand_mdi';
  /** Default `p_dmd_present`. A node scope resolves to its covering incomers (host). */
  tagKey?: string;
  /**
   * Sum mode over several incomers: every one of them, `deviceIds` holds the first only (the identity and name of the
   * alarm). The demand is the sum of their kW; one missing or bad reading makes it unknown, never a partial sum.
   */
  sumDeviceIds?: string[];
  warnPct?: number;
  highPct?: number;
  warnPriority?: EnginePriority;
  highPriority?: EnginePriority;
}
export interface PfRule extends RuleBase {
  type: 'pf_min';
  /** The alarm level when `twoLevel` (level `lolo`), else the only limit (level `on`). */
  min: number;
  /** `twoLevel` only: the warning level (level `lo`); above `min`. */
  warnMin?: number;
  lagOnly: boolean;
  minLoadKw?: number;
  deadband?: Deadband;
}
export type DerivedMetric = 'v_unbalance' | 'i_unbalance' | 'i_load_pct_max';
export interface DerivedRule extends RuleBase {
  type: 'derived_threshold';
  metric: DerivedMetric;
  levels: ThresholdLevels;
  deadband?: Deadband;
  unit?: string;
}
export type EngineRule =
  | ThresholdRule
  | RocRule
  | StaleRule
  | CommRule
  | DataHealthRule
  | CounterResetRule
  | SystemRule
  | DemandMdiRule
  | PfRule
  | DerivedRule;

/** Per-device reference data (template and hierarchy). */
export interface DeviceInfo {
  /** Contract maximum demand in kW (hierarchy `contract_mdi_kw`). */
  contractMdiKw?: number | null;
  /** The site's MDI warning level (%), for a demand rule without its own; null = built-in. */
  mdiAlarmPct?: number | null;
  ratedCurrentA?: number | null;
  /** Multiply `p_*` readings by this to get kW. */
  kwFactor?: number;
}

export interface ValueDelta {
  deviceId: string;
  tagKey: string;
  v: number | null;
  /** 0 good, 1 stale, others bad. */
  q: number;
  /** Sample time (ms); defaults to the batch time. */
  t?: number;
  /** Catch-up only: lowest and highest good reading of the minute `v` is the average of. */
  min?: number | null;
  max?: number | null;
}

export interface EngineEvent {
  id: string | number;
  time: number;
  kind: string;
  deviceId?: string | null;
  /** The stored `detail` of the collector event (line events carry the connection id). */
  detail?: unknown;
}

export interface TagSample {
  v: number | null;
  q: number;
  t: number;
  /** Set by the catch-up replay only (see `ValueDelta`). */
  min?: number | null;
  max?: number | null;
}
export interface DeviceCache {
  online: boolean | null;
  values: Map<string, TagSample>;
  /** Newest sample time (ms), 0 when none. */
  newestT: number;
}

/** What one unit (rule x device) says about one level right now. */
export type ConditionStatus = 'violating' | 'hold' | 'ok' | 'unknown';
export interface Condition {
  level: string;
  status: ConditionStatus;
  value: number | null;
  setpoint: number | null;
  priority: EnginePriority;
  /** Direction used for extremes; `none` = no extreme tracking. */
  direction: 'high' | 'low' | 'none';
  tagKey: string | null;
  phase: string | null;
  /** Tag family and level class, for the incident signature. */
  family?: string;
}

export interface EvalCtx {
  now: number;
  device: DeviceCache | undefined;
  info: DeviceInfo;
  /** The units of a sum rule: every source device with its info (demand sum mode only). */
  sources?: { device: DeviceCache | undefined; info: DeviceInfo }[];
  upstreamUp: boolean;
  /** Samples of one tag inside the buffer (rate of change only). */
  samples: (tagKey: string) => { t: number[]; v: number[] } | undefined;
  health: (deviceId: string) => number | null | undefined;
}

export interface InstanceSnapshot {
  /** `${ruleId}|${deviceId}|${level}`, unique per (rule, device, level). */
  key: string;
  /** Unique per occurrence (increments at every pick-up of this key); the host maps it to a row id. */
  episode: number;
  ruleId: string;
  ruleType: RuleType;
  ruleName: string;
  siteId: string;
  deviceId: string;
  level: string;
  category: AlarmCategory;
  priority: EnginePriority;
  state: AlarmStateName;
  occurrences: number;
  startedAt: number | null;
  lastPickupAt: number | null;
  clearedAt: number | null;
  setpoint: number | null;
  lastValue: number | null;
  tagKey: string | null;
  direction: 'high' | 'low' | 'none';
  extremeValue: number | null;
  extremePhase: string | null;
  extremeAt: number | null;
  shelvedUntil: number | null;
  suppressed: boolean;
  chattering: boolean;
  /** Only the most severe active level of a rule+device is highlighted. */
  highlighted: boolean;
  incidentId: string | null;
  /** Facts a built-in check keeps with its alarm (the data-gap record: its meters and their gaps). */
  extra?: Record<string, unknown>;
}

export interface TransitionInfo {
  kind: AlarmTransitionKind;
  at: number;
  value: number | null;
  actorId?: string | null;
  note?: string | null;
}

export interface IncidentSnapshot {
  id: string;
  siteId: string;
  signature: string;
  category: AlarmCategory;
  title: string;
  startedAt: number;
  endedAt: number | null;
  maxPriority: EnginePriority;
  alarmCount: number;
  deviceCount: number;
  alarmKeys: string[];
}

export type EngineCommand =
  | { kind: 'upsert'; instance: InstanceSnapshot; transition: TransitionInfo | null }
  | {
      kind: 'incident';
      op: 'open' | 'attach' | 'close';
      incident: IncidentSnapshot;
      alarmKey?: string;
    };

export interface AlarmCounts {
  high: number;
  medium: number;
  low: number;
  info: number;
  unacked: number;
  shelved: number;
}
export type EngineFrame =
  | { type: 'alarm'; transition: AlarmTransitionKind | 'update'; alarm: InstanceSnapshot }
  | { type: 'alarm_counts'; counts: AlarmCounts };

export interface EngineOutput {
  commands: EngineCommand[];
  frames: EngineFrame[];
}
export const emptyOutput = (): EngineOutput => ({ commands: [], frames: [] });

export interface EngineSettings {
  /** W: seconds between member pick-ups that still join one incident. */
  incidentWindowS: number;
  /** Q: seconds all members must be inactive before an incident closes. */
  incidentQuietS: number;
  /** More than this many pick-ups per rule per minute sets `chattering`. */
  chatterMaxPerMin: number;
}
export const DEFAULT_ENGINE_SETTINGS: EngineSettings = {
  incidentWindowS: 10,
  incidentQuietS: 60,
  chatterMaxPerMin: 10,
};

export const SHELVE_MAX_MS = 24 * 3600 * 1000;

/** Tags a rule reads (the index key set; `@online` for comm loss). */
export function tagsOf(rule: EngineRule): string[] {
  switch (rule.type) {
    case 'threshold':
      return [rule.tagKey, ...(rule.phaseTagKeys ?? [])];
    case 'rate_of_change':
      return [rule.tagKey];
    case 'comm_loss':
      return ['@online'];
    case 'stale':
      return [rule.tagKey === '*' ? '@any' : rule.tagKey];
    case 'data_health':
      return ['@health'];
    case 'counter_reset':
      return ['@counter_reset'];
    case 'system':
      return rule.check === 'demand_peak_reset' ? ['@demand_peak_reset'] : [];
    case 'demand_mdi':
      return [rule.tagKey ?? 'p_dmd_present'];
    case 'pf_min':
      return ['pf_total', 'pf_total_lead', 'p_total'];
    case 'derived_threshold':
      return rule.metric === 'v_unbalance' ? ['v_an', 'v_bn', 'v_cn'] : ['i_a', 'i_b', 'i_c'];
    default:
      return [];
  }
}
