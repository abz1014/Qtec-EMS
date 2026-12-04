import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';
import { toSiteIso, type CostResponse } from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';
import type { ResolvedGadgetSources } from '@/features/dashboards/gadgets/registry';
import type { HierarchyResponse } from '@qtech-ems/contracts';

export type CostGrain = 'day' | 'month' | 'total';

interface CostArgs {
  /** Hierarchy node ids; empty = the site total meter (server side). */
  nodeIds: readonly string[];
  range: { from: number; to: number } | null;
  grain: CostGrain;
}

const key = (a: CostArgs) =>
  [
    'v2-cost',
    [...a.nodeIds].sort(),
    a.range ? toSiteIso(a.range.from) : null,
    a.range ? toSiteIso(a.range.to) : null,
    a.grain,
  ] as const;

const fetchCost = (a: CostArgs, signal?: AbortSignal) =>
  request<CostResponse>(
    '/cost',
    {
      ...(a.nodeIds.length ? { nodeIds: a.nodeIds.join(',') } : {}),
      from: toSiteIso(a.range!.from),
      to: toSiteIso(a.range!.to),
      grain: a.grain,
    },
    signal ? { signal } : undefined,
  );

/** `GET /cost` (K1): amounts per bucket or in total; `configured: false` carries no amounts. */
export function useCost(a: CostArgs) {
  return useQuery({
    queryKey: key(a),
    queryFn: ({ signal }) => fetchCost(a, signal),
    enabled: a.range !== null,
    placeholderData: keepPreviousData,
    refetchInterval: 5 * 60_000,
  });
}

/** One `GET /cost` per area node (cost by area). */
export function useAreaCosts(areaIds: readonly string[], range: CostArgs['range']) {
  return useQueries({
    queries: areaIds.map((id) => {
      const a: CostArgs = { nodeIds: [id], range, grain: 'total' };
      return {
        queryKey: key(a),
        queryFn: ({ signal }: { signal: AbortSignal }) => fetchCost(a, signal),
        enabled: range !== null,
        refetchInterval: 5 * 60_000,
      };
    }),
  });
}

/**
 * Hierarchy node ids for `GET /cost` from the gadget's resolved sources. No groups = no selection = the
 * site total (empty list). `resolveGadgetSources` already dropped descendants of a selected ancestor, so the
 * ids never overlap. A device source maps to its hierarchy node; a device outside the tree cannot be priced.
 */
export function costNodeIds(
  sources: ResolvedGadgetSources,
  hierarchy: HierarchyResponse | null | undefined,
): { ids: string[]; skipped: number } {
  if (!sources.groups) return { ids: [], skipped: 0 };
  const nodeOf = new Map(
    (hierarchy?.nodes ?? []).filter((n) => n.deviceId).map((n) => [n.deviceId as string, n.id]),
  );
  const ids: string[] = [];
  let skipped = 0;
  for (const g of sources.groups) {
    const id = g.mode === 'device' ? nodeOf.get(g.selectionId) : g.selectionId;
    if (id && g.mode !== 'unknown' && g.mode !== 'empty') ids.push(id);
    else skipped++;
  }
  return { ids: [...new Set(ids)], skipped };
}
