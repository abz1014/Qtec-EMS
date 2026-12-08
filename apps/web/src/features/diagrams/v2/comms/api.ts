import { useQuery } from '@tanstack/react-query';
import type { TopologyDto } from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';

/** The topology is re-read this often; the live store (SSE) covers the seconds in between. */
export const TOPOLOGY_REFETCH_MS = 10_000;

export const topologyKey = (siteId: string | undefined) => ['topology', siteId ?? null] as const;

/** GET /topology (plan rev3 D1). The endpoint is null in the response unless the user is an engineer or above. */
export function useTopology(siteId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: topologyKey(siteId),
    queryFn: ({ signal }) =>
      request<TopologyDto>('/topology', siteId ? { siteId } : undefined, { signal }),
    enabled,
    refetchInterval: TOPOLOGY_REFETCH_MS,
    retry: 1,
  });
}
