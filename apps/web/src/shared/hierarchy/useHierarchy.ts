import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HierarchyDoc, HierarchyResponse } from '@qtech-ems/contracts';
import { api } from '@/shared/api/client';
import { indexHierarchy } from './model';

export const hierarchyKey = (siteId?: string) => ['hierarchy', siteId ?? 'default'] as const;

/** Cached GET /hierarchy. `index` is memoised lookup tables for the response. */
export function useHierarchy(siteId?: string, opts: { enabled?: boolean } = {}) {
  const q = useQuery({
    queryKey: hierarchyKey(siteId),
    queryFn: ({ signal }) => api.hierarchy(siteId, signal),
    staleTime: 60_000,
    enabled: opts.enabled ?? true,
  });
  const index = useMemo(() => (q.data ? indexHierarchy(q.data) : null), [q.data]);
  return { ...q, index };
}

/**
 * PUT /hierarchy with If-Match. On success the cache is replaced with the response. A stale revision
 * surfaces as ApiError 409 (details.currentRevision); a rule violation as 422 (details.issues).
 */
export function useSaveHierarchy(siteId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { doc: HierarchyDoc; revision: number }) => api.putHierarchy(v.doc, v.revision),
    onSuccess: (res: HierarchyResponse) => qc.setQueryData(hierarchyKey(siteId), res),
  });
}
