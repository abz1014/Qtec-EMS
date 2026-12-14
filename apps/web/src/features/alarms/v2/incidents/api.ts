import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type {
  IncidentAlarmsResponse,
  IncidentDetailDto,
  IncidentListResponse,
} from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';
import { useAlarmListPoll } from '@/shared/api/queries';
import type { AlarmV2Dto } from '../contract';

/** `GET /incidents`, `GET /incidents/:id` and `GET /incidents/:id/alarms` (the API's incidents controller). */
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
  alarms: (id: string, q: { limit?: number; cursor?: string }, signal?: AbortSignal) =>
    request<IncidentAlarmsResponse>(
      `/incidents/${encodeURIComponent(id)}/alarms`,
      {
        ...(q.limit !== undefined ? { limit: q.limit } : {}),
        ...(q.cursor ? { cursor: q.cursor } : {}),
      },
      { signal },
    ),
};

/** Cards per page. */
export const INCIDENT_PAGE_SIZE = 10;
/** The timeline draws at most this many alarms of one incident (one page). */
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

export interface IncidentAlarms {
  alarms: AlarmV2Dto[];
  pending: boolean;
  /** The alarm read failed. */
  failed: boolean;
  /** The incident has more alarms than the timeline draws. */
  truncated: boolean;
}

/**
 * The alarms of an incident: one `GET /incidents/:id/alarms` (newest first, the first {@link MAX_TIMELINE_ALARMS}).
 * Keyed under the `['incidents']` prefix, so an incident frame refetches it; the many alarm frames do not.
 */
export function useIncidentAlarms(id: string): IncidentAlarms {
  const q = useQuery({
    queryKey: ['incidents', 'alarms', id] as const,
    queryFn: ({ signal }) => incidentsApi.alarms(id, { limit: MAX_TIMELINE_ALARMS }, signal),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  return {
    alarms: q.data?.items ?? [],
    pending: q.isPending,
    failed: q.isError,
    truncated: q.data?.nextCursor != null,
  };
}
