import {
  ALARM_CATEGORIES,
  ALARM_KIND_INFO,
  AlarmCountsDto,
  AlarmTransitionKind,
  AlarmView,
} from '@qtech-ems/contracts';
import { systemRuleUuid } from '../alarms/engine-map';
import { SYSTEM_RULE_IDS } from '../alarms/engine/system-rules';

/**
 * Alarm v2 repositories (Plan B rev 3 B1.6, AD-B13): rules, alarm instances (with transitions) and
 * incidents on the W5 tables extended by migrations PG 0009 / MSSQL 0010. The W5 `AlarmRepository` in
 * `app.repositories.ts` is untouched (B1.10 retires it); this file only adds. Services depend on the abstract
 * classes (they double as Nest tokens); `pg-alarm.repositories.ts` and `mssql-alarm.repositories.ts` implement them.
 *
 * Rules every implementation follows:
 * - ids are API-generated uuids; every timestamp is supplied by the caller (`at`), never `now()`, so keyset
 *   cursors round-trip exactly (JS dates carry milliseconds, which is what is stored).
 * - occurrences: one `app.alarm` row per occurrence (pick-up to clear). ISA-18.2-lite state is derived (AD-B13).
 * - peak value: `extreme_value` is the only source on read. Writes also mirror `peak_value`: the W5 screens (kept
 *   until wave 4) still read it through `/alarms/active` and `/alarms/history`, so it stays (B1.10 decision), and
 *   so does the legacy partial unique index on doc-less W5 rules.
 * - occurrences (AD-B3), column-free: a live alarm carries the engine pick-up count of its key (rows plus re-arms,
 *   restored at start-up from `occurrenceCounts`); a stored row reports `pickupCounts` = 1 plus the re-arm
 *   pick-ups (`pickup` transitions on an already active row) written on it.
 * - keyset keys are microsecond-exact strings (`lastPickupKey`, ISO UTC with 6 fraction digits) so legacy rows
 *   with microsecond timestamps never skip or repeat at a page boundary.
 * - SQL never reads inside JSON columns (portability rule); JSON is parsed in TypeScript.
 */

/** Thrown when a unique key already exists (same class the W5 repositories use). */
export { DuplicateError } from './app.repositories';

// ---------------------------------------------------------------------------------------------- vocabulary

/** Rule kinds allowed by the DB CHECK: the five W5 kinds plus the generic Phase B types. */
export const ALARM_DB_KINDS = [
  'voltage_ln',
  'frequency',
  'power_factor',
  'demand_mdi',
  'comm_loss',
  'threshold',
  'rate_of_change',
  'stale',
  'data_health',
  'counter_reset',
  'system',
  'pf_min',
  'derived_threshold',
] as const;
export type AlarmDbKind = (typeof ALARM_DB_KINDS)[number];

/** DB CHECK values of `category`: the contracts list (aligned with the DB in B1.7). */
export const ALARM_DB_CATEGORIES = ALARM_CATEGORIES;
export type AlarmDbCategory = (typeof ALARM_DB_CATEGORIES)[number];

/** `info` is new in v2 (the W5 contract type has three). */
export type AlarmDbPriority = 'high' | 'medium' | 'low' | 'info';
export type AlarmLevel = '' | 'hihi' | 'hi' | 'lo' | 'lolo';
export type AlarmDirection = 'low' | 'high' | 'lost';
export type AlarmExtremePhaseDb = 'L1' | 'L2' | 'L3';

/** ISA-18.2-lite state, derived from `state` + `acknowledged_at` (AD-B13). */
export type AlarmAckState = 'active_unacked' | 'active_acked' | 'rtn_unacked' | 'normal';

export const PRIORITY_RANK: Record<AlarmDbPriority, number> = {
  high: 3,
  medium: 2,
  low: 1,
  info: 0,
};
export const RANK_PRIORITY: AlarmDbPriority[] = ['info', 'low', 'medium', 'high'];

/** Cap for list pages and bulk ack. */
export const ALARM_LIST_MAX = 1000;
/** Most device ids one list filter may carry (SQL Server allows 2100 parameters per statement). */
export const ALARM_FILTER_DEVICES_MAX = 500;
/** "Recent" view window. */
export const RECENT_WINDOW_MS = 24 * 3600 * 1000;

// -------------------------------------------------------------------------------------------------- rules

export interface AlarmRuleRecord {
  id: string;
  siteId: string;
  name: string;
  kind: AlarmDbKind;
  category: AlarmDbCategory;
  enabled: boolean;
  priority: AlarmDbPriority;
  /** null = the whole site. */
  scopeNodeId: string | null;
  /** W5 parameter object (numbers or null). `{}` for new generic rules (their data is in `doc`). */
  params: Record<string, number | null>;
  raiseDelayS: number;
  clearDelayS: number;
  /** The rule document. Always present on read: W5 rows (no stored doc) get one synthesised from `params`. */
  doc: Record<string, unknown>;
  /** true when `doc` was synthesised (a W5 row without a stored doc). */
  legacy: boolean;
  isSystemOverride: boolean;
  revision: number;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export interface NewAlarmRuleInput {
  /** Optional pre-generated uuid (the doc may embed its own id); generated when absent. */
  id?: string;
  siteId: string;
  name: string;
  kind: AlarmDbKind;
  category: AlarmDbCategory;
  enabled?: boolean;
  priority: AlarmDbPriority;
  scopeNodeId?: string | null;
  params?: Record<string, number | null>;
  raiseDelayS?: number;
  clearDelayS?: number;
  /** null stores a W5-style legacy row (subject to the partial unique index on site, kind, scope). */
  doc: Record<string, unknown> | null;
  createdBy?: string | null;
  isSystemOverride?: boolean;
  at: Date;
}

export interface AlarmRulePatchInput {
  name?: string;
  category?: AlarmDbCategory;
  enabled?: boolean;
  priority?: AlarmDbPriority;
  scopeNodeId?: string | null;
  params?: Record<string, number | null>;
  raiseDelayS?: number;
  clearDelayS?: number;
  doc?: Record<string, unknown>;
}

export type RuleWriteResult =
  | { kind: 'ok'; record: AlarmRuleRecord }
  | { kind: 'conflict'; currentRevision: number }
  | { kind: 'not_found' };

export interface SystemOverrideInput {
  enabled?: boolean;
  priority?: AlarmDbPriority;
  by: string | null;
  at: Date;
}

/**
 * Alarm rules. `revision` starts at 1 and grows by one on every write (If-Match style optimistic locking);
 * delete is soft (`deleted_at`). System-rule overrides are rows with `is_system_override`, `kind = 'system'`
 * and `name` = the built-in rule key (for example `comm_loss`); only `enabled` and `priority` are meaningful.
 */
export abstract class AlarmRuleRepository {
  /** Not deleted rules of a site (system overrides included), oldest first. */
  abstract list(siteId: string, opts?: { enabledOnly?: boolean }): Promise<AlarmRuleRecord[]>;
  /** null when missing or soft deleted. */
  abstract get(id: string): Promise<AlarmRuleRecord | null>;
  /** Throws DuplicateError for a second doc-less rule with the same (site, kind, scope). */
  abstract create(rule: NewAlarmRuleInput): Promise<AlarmRuleRecord>;
  /** `expectedRevision` null = no check. */
  abstract update(
    id: string,
    patch: AlarmRulePatchInput,
    expectedRevision: number | null,
    at: Date,
  ): Promise<RuleWriteResult>;
  abstract softDelete(
    id: string,
    expectedRevision: number | null,
    at: Date,
  ): Promise<RuleWriteResult>;
  abstract listSystemOverrides(siteId: string): Promise<AlarmRuleRecord[]>;
  /** Creates or updates the override row of one built-in rule (idempotent). */
  abstract setSystemOverride(
    siteId: string,
    systemRuleKey: string,
    change: SystemOverrideInput,
  ): Promise<AlarmRuleRecord>;
}

/** Builds the doc of a W5 row that has none (no data migration: AD-B13). */
export function synthesizeLegacyDoc(r: {
  id: string;
  siteId: string;
  name: string;
  kind: AlarmDbKind;
  category: AlarmDbCategory;
  enabled: boolean;
  priority: AlarmDbPriority;
  scopeNodeId: string | null;
  params: Record<string, number | null>;
  raiseDelayS: number;
  clearDelayS: number;
}): Record<string, unknown> {
  const info = (ALARM_KIND_INFO as Record<string, { label: string } | undefined>)[r.kind];
  return {
    schemaVersion: 1,
    legacy: true,
    id: r.id,
    siteId: r.siteId,
    type: r.kind,
    name: r.name !== '' ? r.name : (info?.label ?? r.kind),
    enabled: r.enabled,
    category: r.category,
    priority: r.priority,
    scope: r.scopeNodeId
      ? { kind: 'node', id: r.scopeNodeId, includeDescendants: true }
      : { kind: 'all' },
    delayOnS: r.raiseDelayS,
    delayOffS: r.clearDelayS,
    params: r.params,
  };
}

// ---------------------------------------------------------------------------------------- alarm instances

export interface AlarmInstanceRecord {
  id: string;
  siteId: string;
  ruleId: string | null;
  ruleRevision: number;
  kind: AlarmDbKind;
  level: AlarmLevel;
  category: AlarmDbCategory;
  /** '' = site wide. */
  deviceId: string;
  tagKey: string | null;
  priority: AlarmDbPriority;
  state: 'active' | 'cleared';
  /** Derived (AD-B13). */
  ackState: AlarmAckState;
  startedAt: Date;
  /** `last_pickup_at`, falling back to `started_at` for W5 rows written without it. */
  lastPickupAt: Date;
  /** The same instant as an ISO UTC string with microseconds (exact keyset key). */
  lastPickupKey: string;
  clearedAt: Date | null;
  lastValue: number | null;
  /** The setpoint that was crossed (W5 column `threshold`). */
  setpoint: number | null;
  unit: string;
  direction: AlarmDirection;
  detail: Record<string, unknown>;
  /** Worst value while active (the only source; W5 `peak_value` is not read). */
  extremeValue: number | null;
  extremeAt: Date | null;
  extremePhase: AlarmExtremePhaseDb | null;
  acknowledgedAt: Date | null;
  acknowledgedBy: string | null;
  ackNote: string | null;
  shelvedUntil: Date | null;
  shelvedBy: string | null;
  shelveNote: string | null;
  suppressed: boolean;
  incidentId: string | null;
  chattering: boolean;
  revision: number;
}

export interface AlarmPickupInput {
  /** Optional pre-generated uuid for a new row (the engine host assigns it before the write so frames carry it). */
  id?: string;
  siteId: string;
  /** null for rules that no longer exist (history outlives rules). */
  ruleId: string | null;
  ruleRevision: number;
  kind: AlarmDbKind;
  level: AlarmLevel;
  category: AlarmDbCategory;
  deviceId: string;
  tagKey: string | null;
  priority: AlarmDbPriority;
  direction: AlarmDirection;
  unit?: string;
  setpoint: number | null;
  value: number | null;
  at: Date;
  detail?: Record<string, unknown>;
  /** Starting extreme (default = `value`). */
  extremeValue?: number | null;
  extremePhase?: AlarmExtremePhaseDb | null;
  /** When the starting extreme was read (default = `at`). */
  extremeAt?: Date | null;
  /** On an already active row: clear its acknowledgement (new pick-up on an acked alarm, AD-B3). */
  rearm?: boolean;
}

export interface AlarmPeak {
  value: number;
  at: Date;
  phase: AlarmExtremePhaseDb | null;
}

export type AlarmPickupResult =
  | { kind: 'opened'; alarm: AlarmInstanceRecord }
  /** An active row for (rule, device, level) already existed; its value, priority and `last_pickup_at` were refreshed. */
  | { kind: 'existing'; alarm: AlarmInstanceRecord };

export interface AckActor {
  /** Display name stored on the alarm (`acknowledged_by`). */
  by: string;
  actorId: string | null;
  note: string | null;
  at: Date;
}

export type AlarmAckOutcome =
  | { kind: 'ok'; alarm: AlarmInstanceRecord }
  | { kind: 'already'; alarm: AlarmInstanceRecord }
  /** `expectedRevision` is stale: another change happened since the client read the alarm. */
  | { kind: 'conflict'; currentRevision: number }
  | { kind: 'not_found' };

export interface AlarmListFilter {
  view: AlarmView;
  /** include = all, only = shelved only, exclude = shelved hidden (default). */
  shelved?: 'include' | 'only' | 'exclude';
  priority?: AlarmDbPriority[];
  category?: AlarmDbCategory[];
  kind?: AlarmDbKind[];
  /** Already merged: explicit device ids plus the devices of a node filter (resolved by the service). */
  deviceIds?: string[];
  /**
   * F-11: meters that count only for a time (`started_at` in `[from, to)`), as well as those of `deviceIds`. With
   * `orOpen`, an alarm that is active or not acknowledged counts even when it started before `from`.
   */
  deviceTimes?: Array<{ deviceId: string; from?: Date; to?: Date; orOpen?: boolean }>;
  /** Only the alarms linked to this incident (`GET /incidents/:id/alarms`). */
  incidentId?: string;
  /** Page in started order (`started_at DESC, id DESC`) without a started range; the keyset needs `after.startedKey`. */
  startedOrder?: boolean;
  /** W5 history filters: stored state and acknowledged or not. */
  state?: 'active' | 'cleared';
  acknowledged?: boolean;
  /** Free text over device id, tag key and rule name (case-insensitive). */
  q?: string;
  /** Bounds on `last_pickup_at`. */
  from?: Date;
  to?: Date;
  /**
   * Bounds on `started_at` (`startedFrom` inclusive, `startedTo` exclusive). Either one switches the list to
   * started order: `ORDER BY started_at DESC, id DESC` with the keyset on (started_at, id), so a re-armed alarm
   * (its last pick-up moves) can never be skipped or repeated while paging. `alarm_site_started_idx` serves it.
   */
  startedFrom?: Date;
  startedTo?: Date;
  /**
   * Keyset position: the last item of the previous page (`lastPickupKey` wins over `lastPickupAt` when present).
   * In started order the position is `startedKey` (microsecond exact, from `next`), which is required there.
   */
  after?: { lastPickupAt: Date; lastPickupKey?: string; startedKey?: string; id: string };
  /** 1 .. ALARM_LIST_MAX (default 25). */
  limit?: number;
  /** Clock for shelved and recent; default `new Date()`. */
  now?: Date;
}

export interface AlarmListPage {
  items: AlarmInstanceRecord[];
  /** Pass back as `after`; null on the last page. */
  next: { lastPickupAt: Date; lastPickupKey: string; startedKey: string; id: string } | null;
}

export interface AlarmTransitionRecord {
  /** bigint as a decimal string. */
  id: string;
  alarmId: string;
  siteId: string;
  time: Date;
  kind: AlarmTransitionKind;
  value: number | null;
  actorId: string | null;
  actorName: string | null;
  note: string | null;
}

export interface NewTransitionInput {
  alarmId: string;
  siteId: string;
  kind: AlarmTransitionKind;
  value?: number | null;
  actorId?: string | null;
  actorName?: string | null;
  note?: string | null;
  at: Date;
}

export interface TransitionQuery {
  siteId: string;
  alarmId?: string;
  kinds?: AlarmTransitionKind[];
  from?: Date;
  to?: Date;
  /** Keyset position: the last item of the previous page (newest first). */
  after?: { time: Date; id: string };
  /** 1 .. ALARM_LIST_MAX (default 25). */
  limit?: number;
}

export interface AlarmTransitionPageRecord {
  items: AlarmTransitionRecord[];
  next: { time: Date; id: string } | null;
}

/**
 * Alarm instances and their transitions. Every state change appends an `app.alarm_transition` row in the same
 * transaction. Counting follows AD-B3: shelved (`shelved_until` in the future) and suppressed instances are
 * excluded from counts and from every view but `all` (shelved ones return with `shelved: 'include' | 'only'`).
 */
export abstract class AlarmInstanceRepository {
  abstract get(id: string): Promise<AlarmInstanceRecord | null>;
  /**
   * Pick-up keyed (rule, device, level): inserts a new active occurrence and a `pickup` transition, or, when one is
   * already active, refreshes it (and with `rearm` clears its acknowledgement and writes a `pickup` transition).
   */
  abstract pickup(input: AlarmPickupInput): Promise<AlarmPickupResult>;
  /**
   * Stores an occurrence that is already over, found by a recheck while the same alarm is on now (owner answers 162
   * and 195): the row is written cleared, so it never meets the open one. Repeatable by `input.id`. Left out by SQL
   * Server (frozen), where such an occurrence is skipped.
   */
  storeCleared?(input: AlarmPickupInput, clearedAt: Date, clearReason?: string): Promise<void>;
  /**
   * A recheck split a row in two (owner answer 182): an operator's acknowledgement and a peak that are dated
   * `since` (the return) or later belong to the new row. `oldPeak` is what the closed row then keeps. Repeatable.
   */
  moveSince?(oldId: string, newId: string, since: Date, oldPeak: AlarmPeak | null): Promise<void>;
  /**
   * Active -> cleared with a `dropout` transition. null when the alarm is not active. `clearReason` is kept in
   * `detail.clearReason` when the clear is not the condition ending (`rule_removed`: its rule or meter went away).
   */
  abstract dropout(
    id: string,
    at: Date,
    lastValue: number | null,
    clearReason?: string,
  ): Promise<AlarmInstanceRecord | null>;
  /** Refresh the live value of an active alarm (no revision bump, no transition). */
  abstract touch(id: string, lastValue: number | null): Promise<void>;
  /**
   * Records a new worst value on an active alarm (`extreme_value`, `extreme_at`, `extreme_phase`) with an `extreme`
   * transition. null when the alarm is not active.
   */
  abstract recordExtreme(
    id: string,
    extreme: { value: number; phase: AlarmExtremePhaseDb | null; at: Date },
    /** `transition: false` stores the value without an `extreme` transition row (default true). */
    opts?: { transition?: boolean },
  ): Promise<AlarmInstanceRecord | null>;
  /** Allowed in active_* and rtn_unacked; acking rtn_unacked gives `normal`. */
  abstract ack(
    id: string,
    actor: AckActor,
    expectedRevision: number | null,
  ): Promise<AlarmAckOutcome>;
  /** One independent outcome per id, in input order (at most ALARM_LIST_MAX). */
  abstract ackMany(
    items: ReadonlyArray<{ id: string; expectedRevision?: number | null }>,
    actor: AckActor,
  ): Promise<AlarmAckOutcome[]>;
  /** Shelve until `until` (writes `shelve`). null when missing. */
  abstract shelve(
    id: string,
    shelf: { until: Date; by: string; note: string; actorId: string | null; at: Date },
  ): Promise<AlarmInstanceRecord | null>;
  /** Clears the shelf (writes `unshelve`, only when it was shelved). null when missing. */
  abstract unshelve(
    id: string,
    at: Date,
    actor?: { by: string | null; actorId: string | null },
  ): Promise<AlarmInstanceRecord | null>;
  /** Writes `suppress` / `unsuppress` (only when the flag changes). null when missing. */
  abstract setSuppressed(
    id: string,
    suppressed: boolean,
    at: Date,
  ): Promise<AlarmInstanceRecord | null>;
  abstract setChattering(id: string, chattering: boolean): Promise<void>;
  /** Merges `patch` into the row's detail (built-in facts that change while the alarm is open). */
  abstract setDetail(id: string, patch: Record<string, unknown>): Promise<void>;
  /** Occurrences of the alarm of `id` (see the header: rows plus re-arm pick-ups). */
  abstract occurrences(id: string): Promise<number>;
  /**
   * Pick-ups written on each row: 1 for the pick-up that opened it plus one per re-arm (at least 1, also for W5 rows
   * that have no transitions). One indexed query by row id; ids that do not exist are absent.
   */
  abstract pickupCounts(ids: readonly string[]): Promise<Map<string, number>>;
  /** Stored occurrence rows per alarm key of a site, key `${ruleId ?? ''}|${deviceId}|${level}` (engine start-up). */
  abstract occurrenceCounts(
    siteId: string,
    opts?: { deviceIds?: readonly string[] },
  ): Promise<Map<string, number>>;
  /** Active rows of a site (engine start-up state). */
  abstract listActive(siteId: string): Promise<AlarmInstanceRecord[]>;
  /** Views of the alarm list; keyset `(last_pickup_at, id)` newest first. */
  abstract list(siteId: string, filter: AlarmListFilter): Promise<AlarmListPage>;
  /** Header counters (AD-B3). */
  abstract counts(siteId: string, now?: Date): Promise<AlarmCountsDto>;
  abstract appendTransition(t: NewTransitionInput): Promise<AlarmTransitionRecord>;
  /** Transition history, newest first, keyset `(time, id)`. */
  abstract history(q: TransitionQuery): Promise<AlarmTransitionPageRecord>;
}

// ------------------------------------------------------------------------------------------------ incidents

export interface IncidentRecord {
  id: string;
  siteId: string;
  signature: string;
  category: AlarmDbCategory;
  title: string;
  startedAt: Date;
  endedAt: Date | null;
  /** `endedAt` is not the real end (the service was stopped): PostgreSQL only. */
  endApproximate?: boolean;
  maxPriority: AlarmDbPriority;
  alarmCount: number;
  deviceCount: number;
}

export interface IncidentDetailRecord extends IncidentRecord {
  alarmIds: string[];
}

export interface IncidentListFilter {
  /** true = not closed, false = closed, undefined = both. */
  open?: boolean;
  from?: Date;
  to?: Date;
  after?: { startedAt: Date; id: string };
  limit?: number;
}

export interface IncidentPage {
  items: IncidentRecord[];
  next: { startedAt: Date; id: string } | null;
}

/** Incidents (correlated alarm groups). `attach` keeps `alarm_count`, `device_count` and `max_priority` exact. */
export abstract class IncidentRepository {
  abstract create(input: {
    id?: string;
    siteId: string;
    signature: string;
    category: AlarmDbCategory;
    title: string;
    startedAt: Date;
    maxPriority: AlarmDbPriority;
  }): Promise<IncidentRecord>;
  /** Links the alarm to the incident and recomputes its counts; `title` optionally replaces the title. null when either is missing. */
  abstract attach(
    incidentId: string,
    alarmId: string,
    title?: string,
  ): Promise<IncidentRecord | null>;
  /** Sets `ended_at` (idempotent: an already closed incident is returned unchanged). */
  abstract close(id: string, endedAt: Date, approximate?: boolean): Promise<IncidentRecord | null>;
  // The next two are left out by SQL Server (frozen): without them an end is never marked or corrected.
  /** Replaces an end marked approximate, and removes the mark; any other end stays. */
  correctEnd?(id: string, endedAt: Date): Promise<void>;
  /** Incidents of a site whose end is marked approximate and is not older than `since`. */
  approximateEnds?(siteId: string, since: Date): Promise<IncidentRecord[]>;
  abstract get(id: string): Promise<IncidentDetailRecord | null>;
  /** The incident row only (no alarm ids); null when unknown. */
  abstract find(id: string): Promise<IncidentRecord | null>;
  /** Open (not closed) incidents of a site, newest first. */
  abstract listOpen(siteId: string): Promise<IncidentRecord[]>;
  abstract list(siteId: string, filter: IncidentListFilter): Promise<IncidentPage>;
}

// ---------------------------------------------------------------------------- shared SQL building (internal)

/** Differences between the PostgreSQL and SQL Server dialects that the shared builders need. */
export interface SqlDialect {
  /** Positional placeholder: `$n` or `@pn`. */
  ph(n: number): string;
  /** Qualified table name: `alarm` (search_path is `app`) or `app.alarm`. */
  tbl(name: string): string;
  falseLit: string;
  /** Column `time` of alarm_transition. */
  timeCol: string;
  /** Wrap a unicode text parameter (nvarchar columns on SQL Server). */
  text(v: string): unknown;
  /** Wrap a float parameter. */
  float(v: number | null): unknown;
  /** `col IN (...)` for a list of strings; pushes the values through `add`. */
  inList(col: string, values: readonly string[], add: (v: unknown) => string): string;
  /** SQL text of a timestamp expression as ISO UTC with 6 fraction digits (`2026-12-03T10:00:00.123456Z`). */
  tsKey(expr: string): string;
  /** A placeholder holding such a key string, converted to the column type. */
  tsParam(placeholder: string): string;
}

/** The expression the list is ordered and paged on. */
export const PICKUP_TS = 'COALESCE(a.last_pickup_at, a.started_at)';
/** The expression of the started order (`startedFrom` / `startedTo`). */
export const STARTED_TS = 'a.started_at';

/** True when the filter asks for started order. */
export const isStartedOrder = (f: AlarmListFilter): boolean =>
  f.startedOrder === true || f.startedFrom !== undefined || f.startedTo !== undefined;

/** ORDER BY of the list for a filter. */
export const alarmOrderBy = (f: AlarmListFilter): string =>
  isStartedOrder(f) ? `${STARTED_TS} DESC, a.id DESC` : `${PICKUP_TS} DESC, a.id DESC`;

/** Escapes LIKE wildcards (the escape character is backslash). */
export const likeEscape = (s: string): string => s.replace(/[\\%_[]/g, (c) => `\\${c}`);

export function clampLimit(limit: number | undefined): number {
  const n = limit === undefined ? 25 : Math.trunc(limit);
  return Math.min(Math.max(Number.isFinite(n) ? n : 25, 1), ALARM_LIST_MAX);
}

/** The visibility rules of AD-B3 as a WHERE clause over alias `a` (and `r` = alarm_rule when `q` is set). */
export function buildAlarmWhere(
  d: SqlDialect,
  siteId: string,
  f: AlarmListFilter,
  now: Date,
): { where: string[]; params: unknown[]; joinRule: boolean } {
  const params: unknown[] = [];
  const add = (v: unknown): string => {
    params.push(v);
    return d.ph(params.length);
  };
  const where: string[] = [`a.site_id = ${add(siteId)}`];
  let nowPh = '';
  const nowRef = (): string => (nowPh ||= add(now));
  const active = `a.state = 'active'`;
  const unacked = `a.acknowledged_at IS NULL`;

  switch (f.view) {
    case 'active':
      where.push(active);
      break;
    case 'unacked':
      where.push(unacked);
      break;
    case 'system_health':
      where.push(`a.category = 'system_health'`, `(${active} OR ${unacked})`);
      break;
    case 'recent':
    case 'all':
      break;
  }
  if (f.view !== 'all') where.push(`a.suppressed = ${d.falseLit}`);

  const shelved = f.shelved ?? 'exclude';
  if (shelved === 'exclude')
    where.push(`(a.shelved_until IS NULL OR a.shelved_until <= ${nowRef()})`);
  else if (shelved === 'only') where.push(`a.shelved_until > ${nowRef()}`);

  if (f.state) where.push(`a.state = ${add(d.text(f.state))}`);
  if (f.acknowledged !== undefined)
    where.push(f.acknowledged ? 'a.acknowledged_at IS NOT NULL' : 'a.acknowledged_at IS NULL');
  if (f.priority?.length) where.push(d.inList('a.priority', f.priority, add));
  if (f.category?.length) where.push(d.inList('a.category', f.category, add));
  if (f.kind?.length) where.push(d.inList('a.kind', f.kind, add));
  if (f.deviceIds) {
    const any = f.deviceIds.length ? [d.inList('a.device_id', f.deviceIds, add)] : [];
    for (const t of f.deviceTimes ?? []) {
      const all = [`a.device_id = ${add(d.text(t.deviceId))}`];
      if (t.from) {
        const since = `${STARTED_TS} >= ${add(t.from)}`;
        all.push(t.orOpen ? `(${since} OR ${active} OR ${unacked})` : since);
      }
      if (t.to) all.push(`${STARTED_TS} < ${add(t.to)}`);
      any.push(`(${all.join(' AND ')})`);
    }
    // An empty list (a node filter that resolved to no meters) matches nothing.
    where.push(any.length ? `(${any.join(' OR ')})` : '1 = 0');
  }
  if (f.incidentId) where.push(`a.incident_id = ${add(d.text(f.incidentId))}`);
  const from =
    f.from ?? (f.view === 'recent' ? new Date(now.getTime() - RECENT_WINDOW_MS) : undefined);
  if (from) where.push(`${PICKUP_TS} >= ${add(from)}`);
  if (f.to) where.push(`${PICKUP_TS} < ${add(f.to)}`);
  if (f.startedFrom) where.push(`${STARTED_TS} >= ${add(f.startedFrom)}`);
  if (f.startedTo) where.push(`${STARTED_TS} < ${add(f.startedTo)}`);

  let joinRule = false;
  const q = f.q?.trim();
  if (q) {
    joinRule = true;
    const like = add(d.text(`%${likeEscape(q.toLowerCase())}%`));
    where.push(
      `(LOWER(a.device_id) LIKE ${like} ESCAPE '\\' OR LOWER(a.tag_key) LIKE ${like} ESCAPE '\\' OR LOWER(r.name) LIKE ${like} ESCAPE '\\')`,
    );
  }
  if (f.after && isStartedOrder(f)) {
    if (!f.after.startedKey)
      throw new Error('A started-order list needs `after.startedKey` (from `next`).');
    const t = d.tsParam(add(f.after.startedKey));
    // `<= t` is redundant with the pair below but lets the planner bound the index range at the cursor
    where.push(
      `${STARTED_TS} <= ${t}`,
      `(${STARTED_TS} < ${t} OR (${STARTED_TS} = ${t} AND a.id < ${add(f.after.id)}))`,
    );
  } else if (f.after) {
    const t = f.after.lastPickupKey
      ? d.tsParam(add(f.after.lastPickupKey))
      : add(f.after.lastPickupAt);
    where.push(`(${PICKUP_TS} < ${t} OR (${PICKUP_TS} = ${t} AND a.id < ${add(f.after.id)}))`);
  }
  return { where, params, joinRule };
}

/** Column list of the alarm select (alias `a`) for a dialect. */
export const alarmSelectCols = (
  d: SqlDialect,
): string => `a.id, a.site_id, a.rule_id, a.rule_revision, a.kind, a.level, a.category, a.device_id,
  a.tag_key, a.priority, a.state, a.started_at, COALESCE(a.last_pickup_at, a.started_at) AS last_pickup_at,
  ${d.tsKey(PICKUP_TS)} AS last_pickup_key, ${d.tsKey(STARTED_TS)} AS started_key, a.cleared_at, a.last_value, a.threshold, a.unit, a.direction, a.detail, a.extreme_value, a.extreme_at,
  a.extreme_phase, a.acknowledged_at, a.acknowledged_by, a.ack_note, a.shelved_until, a.shelved_by, a.shelve_note,
  a.suppressed, a.incident_id, a.chattering, a.revision`;

/** Raw row of ALARM_SELECT_COLS (JSON as returned by the driver: object on PG, string on SQL Server). */
export interface AlarmRow {
  id: string;
  site_id: string;
  rule_id: string | null;
  rule_revision: number;
  kind: AlarmDbKind;
  level: AlarmLevel;
  category: AlarmDbCategory;
  device_id: string;
  tag_key: string | null;
  priority: AlarmDbPriority;
  state: 'active' | 'cleared';
  started_at: Date;
  last_pickup_at: Date;
  last_pickup_key: string;
  started_key: string;
  cleared_at: Date | null;
  last_value: number | null;
  threshold: number | null;
  unit: string;
  direction: AlarmDirection;
  detail: unknown;
  extreme_value: number | null;
  extreme_at: Date | null;
  extreme_phase: AlarmExtremePhaseDb | null;
  acknowledged_at: Date | null;
  acknowledged_by: string | null;
  ack_note: string | null;
  shelved_until: Date | null;
  shelved_by: string | null;
  shelve_note: string | null;
  suppressed: boolean | number;
  incident_id: string | null;
  chattering: boolean | number;
  revision: number;
}

export const parseJsonObject = (v: unknown): Record<string, unknown> => {
  const x = typeof v === 'string' ? (JSON.parse(v) as unknown) : v;
  return x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
};

export function deriveAckState(
  state: 'active' | 'cleared',
  acknowledgedAt: Date | null,
): AlarmAckState {
  if (state === 'active') return acknowledgedAt ? 'active_acked' : 'active_unacked';
  return acknowledgedAt ? 'normal' : 'rtn_unacked';
}

export const toAlarmInstance = (r: AlarmRow): AlarmInstanceRecord => ({
  id: r.id,
  siteId: r.site_id,
  ruleId: r.rule_id,
  ruleRevision: Number(r.rule_revision),
  kind: r.kind,
  level: r.level,
  category: r.category,
  deviceId: r.device_id,
  tagKey: r.tag_key,
  priority: r.priority,
  state: r.state,
  ackState: deriveAckState(r.state, r.acknowledged_at),
  startedAt: r.started_at,
  lastPickupAt: r.last_pickup_at,
  lastPickupKey: r.last_pickup_key,
  clearedAt: r.cleared_at,
  lastValue: r.last_value,
  setpoint: r.threshold,
  unit: r.unit,
  direction: r.direction,
  detail: parseJsonObject(r.detail),
  extremeValue: r.extreme_value,
  extremeAt: r.extreme_at,
  extremePhase: r.extreme_phase,
  acknowledgedAt: r.acknowledged_at,
  acknowledgedBy: r.acknowledged_by,
  ackNote: r.ack_note,
  shelvedUntil: r.shelved_until,
  shelvedBy: r.shelved_by,
  shelveNote: r.shelve_note,
  suppressed: Boolean(r.suppressed),
  incidentId: r.incident_id,
  chattering: Boolean(r.chattering),
  revision: Number(r.revision),
});

export const RULE_SELECT_COLS = `id, site_id, name, kind, category, enabled, priority, scope_node_id, params,
  raise_delay_s, clear_delay_s, doc, is_system_override, revision, created_by, created_at, updated_at, deleted_at`;

export interface RuleRow {
  id: string;
  site_id: string;
  name: string;
  kind: AlarmDbKind;
  category: AlarmDbCategory;
  enabled: boolean | number;
  priority: AlarmDbPriority;
  scope_node_id: string;
  params: unknown;
  raise_delay_s: number;
  clear_delay_s: number;
  doc: unknown;
  is_system_override: boolean | number;
  revision: number;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

export const toRuleRecord = (r: RuleRow): AlarmRuleRecord => {
  const base = {
    id: r.id,
    siteId: r.site_id,
    name: r.name,
    kind: r.kind,
    category: r.category,
    enabled: Boolean(r.enabled),
    priority: r.priority,
    scopeNodeId: r.scope_node_id === '' ? null : r.scope_node_id,
    params: parseJsonObject(r.params) as Record<string, number | null>,
    raiseDelayS: Number(r.raise_delay_s),
    clearDelayS: Number(r.clear_delay_s),
  };
  const hasDoc = r.doc !== null && r.doc !== undefined;
  return {
    ...base,
    doc: hasDoc ? parseJsonObject(r.doc) : synthesizeLegacyDoc(base),
    legacy: !hasDoc,
    isSystemOverride: Boolean(r.is_system_override),
    revision: Number(r.revision),
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    deletedAt: r.deleted_at,
  };
};

export const TRANSITION_SELECT_COLS = (timeCol: string, idAsText: string): string =>
  `${idAsText} AS id, alarm_id, site_id, ${timeCol} AS time, kind, value, actor_id, actor_name, note`;

export interface TransitionRow {
  id: string;
  alarm_id: string;
  site_id: string;
  time: Date;
  kind: AlarmTransitionKind;
  value: number | null;
  actor_id: string | null;
  actor_name: string | null;
  note: string | null;
}

export const toTransitionRecord = (r: TransitionRow): AlarmTransitionRecord => ({
  id: String(r.id),
  alarmId: r.alarm_id,
  siteId: r.site_id,
  time: r.time,
  kind: r.kind,
  value: r.value,
  actorId: r.actor_id,
  actorName: r.actor_name,
  note: r.note,
});

export const INCIDENT_SELECT_COLS =
  'id, site_id, signature, category, title, started_at, ended_at, max_priority, alarm_count, device_count';

export interface IncidentRow {
  id: string;
  site_id: string;
  signature: string;
  category: AlarmDbCategory;
  title: string;
  started_at: Date;
  ended_at: Date | null;
  max_priority: AlarmDbPriority;
  alarm_count: number;
  device_count: number;
  /** Selected by PostgreSQL only. */
  end_approximate?: boolean;
}

export const toIncidentRecord = (r: IncidentRow): IncidentRecord => ({
  id: r.id,
  siteId: r.site_id,
  signature: r.signature,
  category: r.category,
  title: r.title,
  startedAt: r.started_at,
  endedAt: r.ended_at,
  endApproximate: r.end_approximate === true,
  maxPriority: r.max_priority,
  alarmCount: Number(r.alarm_count),
  deviceCount: Number(r.device_count),
});

/** Rank-to-priority for the `MAX(CASE priority ...)` aggregate used by incident counts. */
export const PRIORITY_RANK_CASE = `CASE priority WHEN 'high' THEN 3 WHEN 'medium' THEN 2 WHEN 'low' THEN 1 ELSE 0 END`;
export const priorityFromRank = (rank: number | null): AlarmDbPriority =>
  RANK_PRIORITY[Math.min(Math.max(Number(rank ?? 0), 0), 3)] ?? 'info';

/** The counter query of AD-B3 over alias `a` (works on both engines; `falseLit` is `false` or `0`). */
export function countsSql(d: SqlDialect): string {
  // the data-gap record is informational: it is in no badge count (same rule as the engine's counters)
  const counted = `(a.state = 'active' OR a.acknowledged_at IS NULL) AND a.suppressed = ${d.falseLit} AND (a.rule_id IS NULL OR a.rule_id <> '${systemRuleUuid(SYSTEM_RULE_IDS.lineGap)}')`;
  const notShelved = `(a.shelved_until IS NULL OR a.shelved_until <= ${d.ph(2)})`;
  const live = `${counted} AND ${notShelved}`;
  const n = (cond: string) => `SUM(CASE WHEN ${cond} THEN 1 ELSE 0 END)`;
  return `SELECT
      ${n(`${live} AND a.priority = 'high'`)} AS high,
      ${n(`${live} AND a.priority = 'medium'`)} AS medium,
      ${n(`${live} AND a.priority = 'low'`)} AS low,
      ${n(`${live} AND a.priority = 'info'`)} AS info,
      ${n(`${live} AND a.acknowledged_at IS NULL`)} AS unacked,
      ${n(`${counted} AND a.shelved_until > ${d.ph(2)}`)} AS shelved
    FROM ${d.tbl('alarm')} a
   WHERE a.site_id = ${d.ph(1)} AND (a.state = 'active' OR a.acknowledged_at IS NULL)`;
}

export const toCounts = (r: Record<string, unknown> | undefined): AlarmCountsDto => ({
  high: Number(r?.high ?? 0),
  medium: Number(r?.medium ?? 0),
  low: Number(r?.low ?? 0),
  info: Number(r?.info ?? 0),
  unacked: Number(r?.unacked ?? 0),
  shelved: Number(r?.shelved ?? 0),
});
