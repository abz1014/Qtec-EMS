import { useQuery } from '@tanstack/react-query';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import { api } from '@/shared/api/client';
import { hierarchyKey } from '@/shared/hierarchy/useHierarchy';

/**
 * The cached GET /hierarchy (same query key as `useHierarchy`, so one request) without building the lookup
 * index, and `undefined` for an answer that is not a hierarchy (`nodes` or `retired` not arrays), so a
 * partial reply never reaches the trend code.
 */
export function useHierarchyData(): HierarchyResponse | undefined {
  const q = useQuery({
    queryKey: hierarchyKey(),
    queryFn: ({ signal }) => api.hierarchy(undefined, signal),
    staleTime: 60_000,
  });
  const d = q.data;
  return d && Array.isArray(d.nodes) && Array.isArray(d.retired) ? d : undefined;
}
