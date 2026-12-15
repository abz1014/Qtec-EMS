/**
 * The v2 alarm API shapes the Alarms pages are built on. The source of truth is
 * `packages/contracts/src/alarmApi.ts`; this module only re-exports the names the pages use.
 */
export type {
  AlarmAckOutcomeKind,
  AlarmAckResult,
  AlarmAckState,
  AlarmCategory,
  AlarmCountsDto,
  AlarmDetailDto,
  AlarmExtremeFields,
  AlarmLevel,
  AlarmListResponse,
  AlarmPriorityV2,
  AlarmRuleSummaryDto,
  AlarmTransitionDto,
  AlarmV2Dto,
  AlarmV2Fields,
  IncidentAlarmsResponse,
  BulkAckResponse,
  IncidentDto,
} from '@qtech-ems/contracts';
