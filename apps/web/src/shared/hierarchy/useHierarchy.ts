import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HierarchyDoc, HierarchyResponse } from '@qtech-ems/contracts';
import { api } from '@/shared/api/client';
import { indexHierarchy } from './model';

export const hierarchyKey = (siteId?: string) => ['hierarchy', siteId ?? 'default'] as const;

/** A reply that is a hierarchy: `nodes` and `retired` are arrays (a partial or stubbed answer is not). */
const isHierarchy = (d: HierarchyResponse | undefined): d is HierarchyResponse =>
  !!d && Array.isArray(d.nodes) && Array.isArray(d.retired);

/** Cached GET /hierarchy. `index` is memoised lookup tables for the response; `data` is undefined for a malformed reply. */
export function useHierarchy(siteId?: string, opts: { enabled?: boolean } = {}) {
  const q = useQuery({
    queryKey: hierarchyKey(siteId),
    queryFn: ({ signal }) => api.hierarchy(siteId, signal),
    staleTime: 60_000,
    enabled: opts.enabled ?? true,
  });
  const data = isHierarchy(q.data) ? q.data : undefined;
  const index = useMemo(() => (data ? indexHierarchy(data) : null), [data]);
  return { ...q, data, index };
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
