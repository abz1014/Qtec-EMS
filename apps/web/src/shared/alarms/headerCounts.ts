import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { ALARM_QUERY_PREFIX, INCIDENT_QUERY_PREFIX } from './frames';
import { alarmStore, ALARM_POLL_FALLBACK_MS, useAlarmStore } from './store';

/** The three counters the header shows (AD-B3: shelved and suppressed excluded, `info` not included). */
export interface HeaderCounts {
  high: number;
  medium: number;
  low: number;
}

/**
 * Header alarm counters. While the SSE stream is up they come from the `alarm_counts` frames in the alarm
 * store (no request at all); until the first frame, and whenever the stream is down, they come from
 * GET /alarms/active polled every 15 s (the same numbers, so the header does not change either way).
 * Also refetches the alarm and incident lists once the stream reconnects after a drop.
 */
export function useHeaderAlarmCounts(siteId: string | undefined): HeaderCounts | null {
  const qc = useQueryClient();
  const sseUp = useAlarmStore((s) => s.sseUp);
  const pushed = useAlarmStore((s) => s.counts);
  const fromStream = sseUp && pushed !== null;

  const polled = useQuery({
    queryKey: ['alarms', 'header-counts', siteId ?? null] as const,
    queryFn: ({ signal }) => api.alarmsActive(siteId, signal),
    select: (r): HeaderCounts => ({
      high: r.counts.high,
      medium: r.counts.medium,
      low: r.counts.low,
    }),
    refetchInterval: ALARM_POLL_FALLBACK_MS,
    enabled: siteId !== undefined && !fromStream,
  });

  useReconnectInvalidation(() => {
    void qc.invalidateQueries({ queryKey: ALARM_QUERY_PREFIX });
    void qc.invalidateQueries({ queryKey: INCIDENT_QUERY_PREFIX });
  });

  if (fromStream) return { high: pushed.high, medium: pushed.medium, low: pushed.low };
  return polled.data ?? null;
}

/** Calls `fn` each time the SSE stream comes back after it dropped (not on the first connect). */
export function useReconnectInvalidation(fn: () => void, store = alarmStore): void {
  const cb = useRef(fn);
  cb.current = fn;
  useEffect(() => {
    let wasUp = store.getState().sseUp;
    let dropped = false;
    return store.subscribe((s) => {
      if (s.sseUp === wasUp) return;
      wasUp = s.sseUp;
      if (!s.sseUp) dropped = true;
      else if (dropped) {
        dropped = false;
        cb.current();
      }
    });
  }, [store]);
}
