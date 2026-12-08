import { useInfiniteQuery, useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query';
import type { IncidentDetailDto, IncidentListResponse } from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';
import { useAlarmListPoll } from '@/shared/api/queries';
import { alarmsV2Api } from '../api';
import type { AlarmDetailDto, AlarmV2Dto } from '../contract';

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

/** At most this many alarm reads of one incident run at once (the rest wait, other queries are not blocked). */
const MAX_CONCURRENT = 6;
let running = 0;
const waiting: (() => void)[] = [];
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT) await new Promise<void>((r) => waiting.push(r));
  running += 1;
  try {
    return await fn();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

export interface IncidentAlarms {
  alarms: AlarmV2Dto[];
  pending: boolean;
  /** Reads that failed, and reads attempted. */
  failedCount: number;
  total: number;
}

// A stable function: `useQueries` then returns the same object while no result changed.
const combine = (results: UseQueryResult<AlarmDetailDto>[]): IncidentAlarms => ({
  alarms: results.flatMap((r) => (r.data ? [r.data.alarm] : [])),
  pending: results.some((r) => r.isPending),
  failedCount: results.filter((r) => r.isError).length,
  total: results.length,
});

/**
 * The alarms of an incident (the API has no list-by-incident, so each id is read with `GET /alarms/:id`).
 * Keyed outside the `['alarms']` prefix so the many alarm frames do not refetch them; only an incident frame
 * (prefix `['incidents']`) does. Reads run six at a time.
 */
export function useIncidentAlarms(ids: readonly string[] | undefined) {
  const shown = (ids ?? []).slice(0, MAX_TIMELINE_ALARMS);
  const r = useQueries({
    queries: shown.map((id) => ({
      queryKey: ['incidents', 'alarm', id] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        limited(() => alarmsV2Api.detail(id, signal)),
      staleTime: 5 * 60_000,
      refetchOnWindowFocus: false,
    })),
    combine,
  });
  return { ...r, truncated: (ids?.length ?? 0) > MAX_TIMELINE_ALARMS };
}
