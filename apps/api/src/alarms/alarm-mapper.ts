/** Record / engine snapshot -> API DTO mapping (B1.10). Pure. */
import {
  ALARM_KIND_INFO,
  type AlarmDto,
  type AlarmKind,
  type AlarmTransitionDto,
  type AlarmV2Dto,
  type IncidentDto,
} from '@qtech-ems/contracts';
import type {
  AlarmInstanceRecord,
  AlarmTransitionRecord,
  IncidentRecord,
} from '../app-db/alarm.repositories';
import { dbDirection, dbLevel, dbPhase, toPriorityV2 } from './engine-map';
import { isActiveState, type IncidentSnapshot, type InstanceSnapshot } from './engine/state';

/** Names the DTOs borrow from the site directory. */
export interface DtoNames {
  deviceName(deviceId: string): string | null;
  nodePath(deviceId: string): string | null;
  /** True for a real meter id (the chattering alarm of a rule stores the rule id as its source). */
  knownDevice(deviceId: string): boolean;
}

export const iso = (ms: number | null): string | null =>
  ms === null ? null : new Date(ms).toISOString();

const labelOf = (kind: string): string =>
  (ALARM_KIND_INFO as Record<string, { label: string } | undefined>)[kind]?.label ?? kind;

/** Magnitude as a share of nominal (ITIC y axis); only for alarms that carry a nominal in their detail. */
function magnitude(extreme: number | null, detail: Record<string, unknown>): number | null {
  const nominal = detail['nominal'];
  if (extreme === null || typeof nominal !== 'number' || !(nominal > 0)) return null;
  return Math.round((extreme / nominal) * 1000) / 10;
}

const seconds = (a: number, b: number): number => Math.max(0, Math.round((b - a) / 100) / 10);

function deviceFields(deviceId: string, kind: string, names: DtoNames) {
  const known = deviceId !== '' && (kind !== 'system' || names.knownDevice(deviceId));
  return {
    deviceId: known ? deviceId : null,
    deviceName: known ? names.deviceName(deviceId) : null,
    nodePath: known ? names.nodePath(deviceId) : null,
  };
}

export interface RecordExtras {
  /** Engine pick-up count of a live alarm, else `pickupCounts` of the row. */
  occurrences: number;
  /** From the engine when the instance is live; false otherwise. */
  highlighted: boolean;
}

/** An alarm row as the v2 API shows it (`GET /alarms`, detail, ack result). */
export function recordToDto(r: AlarmInstanceRecord, names: DtoNames, x: RecordExtras): AlarmV2Dto {
  const detail = r.detail;
  return {
    id: r.id,
    siteId: r.siteId,
    ruleId: r.ruleId,
    kind: r.kind,
    ...deviceFields(r.deviceId, r.kind, names),
    priority: r.priority,
    state: r.state,
    startedAt: r.startedAt.toISOString(),
    clearedAt: r.clearedAt ? r.clearedAt.toISOString() : null,
    peakValue: r.extremeValue,
    lastValue: r.lastValue,
    threshold: r.setpoint,
    unit: r.unit,
    tagKey: r.tagKey,
    direction: r.direction,
    detail,
    acknowledgedAt: r.acknowledgedAt ? r.acknowledgedAt.toISOString() : null,
    acknowledgedBy: r.acknowledgedBy,
    ackNote: r.ackNote,
    extremeValue: r.extremeValue,
    extremePhase: r.extremePhase,
    durationS: r.clearedAt ? seconds(r.startedAt.getTime(), r.clearedAt.getTime()) : null,
    magnitudePct: magnitude(r.extremeValue, detail),
    level: r.level,
    category: r.category,
    ruleName: typeof detail['ruleName'] === 'string' ? detail['ruleName'] : labelOf(r.kind),
    ruleType: r.kind,
    ackState: r.ackState,
    lastPickupAt: r.lastPickupAt.toISOString(),
    occurrences: x.occurrences,
    highlighted: x.highlighted,
    shelvedUntil: r.shelvedUntil ? r.shelvedUntil.toISOString() : null,
    shelvedBy: r.shelvedBy,
    shelveNote: r.shelveNote,
    suppressed: r.suppressed,
    chattering: r.chattering,
    incidentId: r.incidentId,
    revision: r.revision,
  };
}

/** The W5 shape (`/alarms/active`, `/alarms/history` keep returning it until the v1 screens go in wave 4). */
export function recordToW5(r: AlarmInstanceRecord): AlarmDto {
  return {
    id: r.id,
    siteId: r.siteId,
    ruleId: r.ruleId,
    kind: r.kind as AlarmKind,
    deviceId: r.deviceId === '' ? null : r.deviceId,
    priority: r.priority as AlarmDto['priority'],
    state: r.state,
    startedAt: r.startedAt.toISOString(),
    clearedAt: r.clearedAt ? r.clearedAt.toISOString() : null,
    peakValue: r.extremeValue,
    lastValue: r.lastValue,
    threshold: r.setpoint,
    unit: r.unit,
    tagKey: r.tagKey,
    direction: r.direction,
    detail: r.detail,
    acknowledgedAt: r.acknowledgedAt ? r.acknowledgedAt.toISOString() : null,
    acknowledgedBy: r.acknowledgedBy,
    ackNote: r.ackNote,
  };
}

/** What the host knows about a live instance besides its engine snapshot. */
export interface LiveMeta {
  id: string;
  dbRuleId: string | null;
  kind: string;
  unit: string;
  ack: { at: number; by: string | null; note: string | null } | null;
}

/**
 * The engine snapshot as an `alarm` frame / API alarm. `highlighted` is the caller's fresh value (the snapshot of a
 * past transition can be stale when a sibling level picked up or dropped out later). `revision` is null: the
 * row is written behind the frame.
 */
export function snapshotToDto(
  s: InstanceSnapshot,
  m: LiveMeta,
  names: DtoNames,
  highlighted: boolean,
): AlarmV2Dto {
  const active = isActiveState(s.state);
  const acked = s.state === 'active_acked' || s.state === 'normal';
  const ack = acked ? m.ack : null;
  const detail: Record<string, unknown> = { ruleName: s.ruleName, ruleType: s.ruleType };
  if (s.extremePhase) detail['phase'] = s.extremePhase;
  const startedAt = s.startedAt ?? s.lastPickupAt ?? Date.now();
  return {
    id: m.id,
    siteId: s.siteId,
    ruleId: m.dbRuleId,
    kind: m.kind,
    ...deviceFields(s.deviceId, m.kind, names),
    priority: toPriorityV2(s.priority),
    state: active ? 'active' : 'cleared',
    startedAt: new Date(startedAt).toISOString(),
    clearedAt: active ? null : iso(s.clearedAt),
    peakValue: s.extremeValue,
    lastValue: s.lastValue,
    threshold: s.setpoint,
    unit: m.unit,
    tagKey: s.tagKey,
    direction: dbDirection(s.direction),
    detail,
    acknowledgedAt: ack ? new Date(ack.at).toISOString() : null,
    acknowledgedBy: ack?.by ?? null,
    ackNote: ack?.note ?? null,
    extremeValue: s.extremeValue,
    extremePhase: dbPhase(s.extremePhase),
    durationS: !active && s.clearedAt !== null ? seconds(startedAt, s.clearedAt) : null,
    magnitudePct: null,
    level: dbLevel(s.ruleType, s.level),
    category: s.category,
    ruleName: s.ruleName,
    ruleType: m.kind,
    ackState: s.state,
    lastPickupAt: new Date(s.lastPickupAt ?? startedAt).toISOString(),
    occurrences: s.occurrences,
    highlighted,
    shelvedUntil: iso(s.shelvedUntil),
    shelvedBy: null,
    shelveNote: null,
    suppressed: s.suppressed,
    chattering: s.chattering,
    incidentId: s.incidentId,
    revision: null,
  };
}

export const transitionToDto = (t: AlarmTransitionRecord): AlarmTransitionDto => ({
  id: t.id,
  alarmId: t.alarmId,
  time: t.time.toISOString(),
  kind: t.kind,
  value: t.value,
  actorId: t.actorId,
  actorName: t.actorName,
  note: t.note,
});

export const incidentToDto = (i: IncidentRecord): IncidentDto => ({
  id: i.id,
  siteId: i.siteId,
  signature: i.signature,
  category: i.category,
  title: i.title,
  startedAt: i.startedAt.toISOString(),
  endedAt: i.endedAt ? i.endedAt.toISOString() : null,
  endApproximate: i.endApproximate === true,
  maxPriority: i.maxPriority,
  alarmCount: i.alarmCount,
  deviceCount: i.deviceCount,
});

export const incidentSnapshotToDto = (i: IncidentSnapshot): IncidentDto => ({
  id: i.id,
  siteId: i.siteId,
  signature: i.signature,
  category: i.category,
  title: i.title,
  startedAt: new Date(i.startedAt).toISOString(),
  endedAt: iso(i.endedAt),
  maxPriority: toPriorityV2(i.maxPriority),
  alarmCount: i.alarmCount,
  deviceCount: i.deviceCount,
});
