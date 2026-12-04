import type {
  AlarmCountsDto,
  AlarmCountsFrame,
  AlarmFrame,
  IncidentDto,
} from '@qtech-ems/contracts';

/** SSE `incident` frame (the contracts define alarm and alarm_counts only). */
export interface IncidentFrame {
  type: 'incident';
  incident: IncidentDto;
}

export type { AlarmCountsFrame, AlarmFrame };

/** Called by the live connection for each alarm or incident frame. */
export type AlarmFrameHandler = (
  kind: 'alarm' | 'incident',
  frame: AlarmFrame | IncidentFrame,
) => void;

/** Query-key prefixes that go stale when an alarm or incident frame arrives. */
export const ALARM_QUERY_PREFIX = ['alarms'] as const;
export const INCIDENT_QUERY_PREFIX = ['incidents'] as const;

/** Accepts `{type:'alarm_counts', counts}` or a bare counts object; null when malformed. */
export function parseCountsFrame(data: unknown): AlarmCountsDto | null {
  if (typeof data !== 'object' || data === null) return null;
  const raw = (data as { counts?: unknown }).counts ?? data;
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const keys = ['high', 'medium', 'low', 'info', 'unacked', 'shelved'] as const;
  const out = {} as Record<(typeof keys)[number], number>;
  for (const k of keys) {
    const v = o[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    out[k] = v;
  }
  return out;
}
