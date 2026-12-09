import { useQuery } from '@tanstack/react-query';
import type { AlarmListResponse, Health } from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';
import { useAlarmListPoll } from '@/shared/api/queries';

/** GET /health is public and cheap; it is read this often (the counters move slowly). */
export const HEALTH_REFETCH_MS = 15_000;

export function useServerHealth() {
  return useQuery({
    queryKey: ['health', 'server'] as const,
    queryFn: ({ signal }) => request<Health>('/health', undefined, { signal }),
    refetchInterval: HEALTH_REFETCH_MS,
    retry: 1,
  });
}

/**
 * The open system-health alarms (communication loss, stale values, ...). Under the `alarms` key, so an alarm
 * frame refreshes it with the other alarm lists; it never touches the topology query.
 */
export function useSystemHealthAlarms(siteId: string | undefined, enabled = true) {
  const refetchInterval = useAlarmListPoll();
  return useQuery({
    queryKey: ['alarms', 'v2', 'comms-health', siteId ?? null] as const,
    queryFn: ({ signal }) =>
      request<AlarmListResponse>(
        '/alarms',
        { view: 'system_health', limit: 100, ...(siteId ? { siteId } : {}) },
        { signal },
      ),
    refetchInterval,
    enabled,
    retry: 1,
  });
}
