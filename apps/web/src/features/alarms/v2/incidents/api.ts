import { useInfiniteQuery, useQueries, useQuery } from '@tanstack/react-query';
import type { IncidentDetailDto, IncidentListResponse } from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';
import { useAlarmListPoll } from '@/shared/api/queries';
import { alarmsV2Api } from '../api';
import type { AlarmV2Dto } from '../contract';

/** `GET /incidents` and `GET /incidents/:id` (the API's incidents controller). */
export const incidentsApi = {
  list: (q: { limit?: number; cursor?: string; open?: boolean }, signal?: AbortSignal) =>
    request<IncidentListResponse>(
      '/incidents',
      {
        ...(q.limit !== undefined ? { limit: q.limit } : {}),
        ...(q.cursor ? { cursor: q.cursor } : {}),
        ...(q.open !== undefined ? { open: String(q.open) } : {}),
      },
      { signal },
    ),
  get: (id: string, signal?: AbortSignal) =>
    request<IncidentDetailDto>(`/incidents/${encodeURIComponent(id)}`, undefined, { signal }),
};

/** Cards per page. */
export const INCIDENT_PAGE_SIZE = 10;
/** The timeline draws at most this many alarms of one incident (each is one request). */
export const MAX_TIMELINE_ALARMS = 100;

/** Newest-first incidents, keyset-paged. `incident` frames invalidate the `['incidents']` prefix. */
export function useIncidentPages() {
  const refetchInterval = useAlarmListPoll();
  return useInfiniteQuery({
    queryKey: ['incidents', 'list', INCIDENT_PAGE_SIZE] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) =>
      incidentsApi.list(
        { limit: INCIDENT_PAGE_SIZE, ...(pageParam ? { cursor: pageParam } : {}) },
        signal,
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval,
  });
}

export function useIncident(id: string) {
  const refetchInterval = useAlarmListPoll();
  return useQuery({
    queryKey: ['incidents', 'detail', id] as const,
    queryFn: ({ signal }) => incidentsApi.get(id, signal),
    refetchInterval,
  });
}

/** The alarms of an incident (the API has no list-by-incident, so each id is read with `GET /alarms/:id`). */
export function useIncidentAlarms(ids: readonly string[] | undefined) {
  const shown = (ids ?? []).slice(0, MAX_TIMELINE_ALARMS);
  const results = useQueries({
    queries: shown.map((id) => ({
      queryKey: ['alarms', 'v2', 'detail', id] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) => alarmsV2Api.detail(id, signal),
    })),
  });
  const alarms: AlarmV2Dto[] = results.flatMap((r) => (r.data ? [r.data.alarm] : []));
  return {
    alarms,
    pending: results.some((r) => r.isPending),
    failed: results.length > 0 && results.every((r) => r.isError),
    truncated: (ids?.length ?? 0) > MAX_TIMELINE_ALARMS,
  };
}
