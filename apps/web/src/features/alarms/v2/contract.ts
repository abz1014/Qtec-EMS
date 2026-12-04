/**
 * The v2 alarm API shapes the Alarms pages are built on.
 *
 * Source of truth: `packages/contracts/src/alarmApi.ts` as published by B1.10 (PR #141: AlarmV2Dto,
 * AlarmListResponse, AlarmDetailDto, AlarmAckResult, BulkAckResponse, AlarmLevel, AlarmAckState).
 * Those types are not on `main` yet, so they are mirrored here, field for field. When #141 merges, delete
 * the mirrored block below and re-export the same names from `@qtech-ems/contracts`; nothing else changes.
 */
import type {
  AlarmCategory,
  AlarmCountsDto,
  AlarmDto,
  AlarmExtremeFields,
  AlarmPriorityV2,
  AlarmTransitionDto,
  IncidentDto,
} from '@qtech-ems/contracts';

export type {
  AlarmCategory,
  AlarmCountsDto,
  AlarmExtremeFields,
  AlarmPriorityV2,
  AlarmTransitionDto,
  IncidentDto,
} from '@qtech-ems/contracts';

// ---- mirrored from B1.10 (PR #141) alarmApi.ts: remove when it is on main ------------------------------

export type AlarmLevel = '' | 'hihi' | 'hi' | 'lo' | 'lolo';
export type AlarmAckState = 'active_unacked' | 'active_acked' | 'rtn_unacked' | 'normal';

export interface AlarmV2Fields {
  level: AlarmLevel;
  category: AlarmCategory;
  ruleName: string;
  ruleType: string;
  ackState: AlarmAckState;
  lastPickupAt: string;
  occurrences: number;
  deviceName: string | null;
  /** Hierarchy path as names, e.g. "Site / Line 1 / Feeder 3"; null when the meter is not placed. */
  nodePath: string | null;
  highlighted: boolean;
  shelvedUntil: string | null;
  shelvedBy: string | null;
  shelveNote: string | null;
  suppressed: boolean;
  chattering: boolean;
  incidentId: string | null;
  /** If-Match revision; null in SSE frames. */
  revision: number | null;
}

export type AlarmV2Dto = Omit<AlarmDto, 'priority' | 'kind'> &
  AlarmExtremeFields &
  AlarmV2Fields & { priority: AlarmPriorityV2; kind: string };

export interface AlarmListResponse {
  items: AlarmV2Dto[];
  nextCursor: string | null;
  counts: AlarmCountsDto;
}

export interface AlarmRuleSummaryDto {
  id: string;
  name: string;
  type: string;
  priority: AlarmPriorityV2;
  enabled: boolean;
  builtIn: boolean;
}

export interface AlarmDetailDto {
  alarm: AlarmV2Dto;
  transitions: AlarmTransitionDto[];
  rule: AlarmRuleSummaryDto | null;
  incident: IncidentDto | null;
}

export type AlarmAckOutcomeKind = 'ok' | 'already' | 'conflict' | 'not_found';
export interface AlarmAckResult {
  id: string;
  outcome: AlarmAckOutcomeKind;
  currentRevision?: number;
  alarm?: AlarmV2Dto;
}
export interface BulkAckResponse {
  acked: number;
  results: AlarmAckResult[];
}
