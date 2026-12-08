import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { ALARM_POLL_FALLBACK_MS, useAlarmStore } from './store';

/** The three counters the header shows (AD-B3: shelved and suppressed excluded, `info` not included). */
export interface HeaderCounts {
  high: number;
  medium: number;
  low: number;
}

/**
 * Header alarm counters. While the SSE stream is up they come from the `alarm_counts` frames in the alarm
 * store (no request at all); until the first frame, and whenever the stream is down, they come from
 * GET /alarms/counts polled every 15 s: the server's own AD-B3 count (active or returned-to-normal-unacknowledged,
 * shelved and suppressed excluded, `info` outside H/M/L), which is what it pushes. GET /alarms/active is NOT used:
 * it lists state=active only, so it would miss returned-to-normal alarms that are still unacknowledged.
 */
export function useHeaderAlarmCounts(siteId: string | undefined): HeaderCounts | null {
  const sseUp = useAlarmStore((s) => s.sseUp);
  const pushed = useAlarmStore((s) => s.counts);
  const fromStream = sseUp && pushed !== null;

  const polled = useQuery({
    queryKey: ['alarms', 'header-counts', siteId ?? null] as const,
    queryFn: ({ signal }) => api.alarmCounts(siteId, signal),
    select: (c): HeaderCounts => ({ high: c.high, medium: c.medium, low: c.low }),
    refetchInterval: ALARM_POLL_FALLBACK_MS,
    enabled: siteId !== undefined && !fromStream,
  });

  if (fromStream) return { high: pushed.high, medium: pushed.medium, low: pushed.low };
  return polled.data ?? null;
}
