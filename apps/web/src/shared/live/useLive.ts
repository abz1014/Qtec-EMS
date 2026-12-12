import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { runAsBackground } from '../api/background';
import { queryKeys } from '../api/queries';
import type { Overview } from '../api/types';
import { ALARM_QUERY_PREFIX, INCIDENT_QUERY_PREFIX } from '../alarms/frames';
import { refreshQueries } from '../alarms/refresh';
import { connectLive } from './connection';
import {
  liveStore,
  useLiveStore,
  type HistoryPoint,
  type LiveDevice,
  type LiveStatus,
} from './store';

export const POLL_FALLBACK_MS = 5000;

/**
 * Mount once (see app/providers). Opens the shared EventSource and, while it is down, polls
 * /overview every 5 s and feeds the result into the same store.
 */
export function useLiveConnection(): void {
  const qc = useQueryClient();

  // A dropped stream may be an expired session: GET /auth/me answers 401, which the client's
  // unauthorized handler turns into a redirect to /login (the stream itself cannot show its status).
  useEffect(
    () =>
      connectLive({
        store: liveStore,
        onFail: () => runAsBackground(() => void api.me().catch(() => undefined)),
        // Alarm and incident lists refetch when the engine pushes a change (no polling while SSE is up).
        // The stream missed frames while it was down: refetch the lists once it is back.
        onReconnect: () =>
          runAsBackground(() => {
            void refreshQueries(qc, ALARM_QUERY_PREFIX);
            void refreshQueries(qc, INCIDENT_QUERY_PREFIX);
          }),
        onAlarmFrame: (kind) =>
          runAsBackground(
            () =>
              void refreshQueries(
                qc,
                kind === 'alarm' ? ALARM_QUERY_PREFIX : INCIDENT_QUERY_PREFIX,
              ),
          ),
      }),
    [qc],
  );

  useEffect(() => {
    const unsub = qc.getQueryCache().subscribe((ev) => {
      if (ev.type !== 'updated' || ev.query.queryHash !== JSON.stringify(queryKeys.overview))
        return;
      const data = ev.query.state.data as Overview | undefined;
      if (data && liveStore.getState().status !== 'live') liveStore.getState().applyOverview(data);
    });
    return unsub;
  }, [qc]);
}

/** Refetch interval for /overview: slow keep-fresh when live (today kWh), 5 s when SSE is down. */
export function useOverviewRefetchMs(): number {
  const status = useLiveStore((s) => s.status);
  return status === 'live' ? 30_000 : POLL_FALLBACK_MS;
}

export function useLiveStatus(): LiveStatus {
  return useLiveStore((s) => s.status);
}

export function useLiveDevice(id: string): LiveDevice | undefined {
  return useLiveStore((s) => s.devices[id]);
}

export function useLiveValue(id: string, key: string) {
  return useLiveStore((s) => s.devices[id]?.values[key]);
}

const EMPTY: HistoryPoint[] = [];
export function useLiveHistory(id: string): HistoryPoint[] {
  return useLiveStore((s) => s.history[id] ?? EMPTY);
}
