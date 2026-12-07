import { useMemo } from 'react';
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';
import { toSiteIso, type CostResponse } from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';
import type { ResolvedGadgetSources } from '@/features/dashboards/gadgets/registry';
import type { GadgetDoc, HierarchyResponse } from '@qtech-ems/contracts';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';

export type CostGrain = 'day' | 'month' | 'total';

interface CostArgs {
  /** Hierarchy node ids; empty = the site total meter (server side). */
  nodeIds: readonly string[];
  range: { from: number; to: number } | null;
  grain: CostGrain;
}

const key = (a: CostArgs) =>
  [
    'cost',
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

export type CostTarget =
  { state: 'loading' } | { state: 'empty' } | { state: 'ready'; ids: string[] };

/**
 * What `GET /cost` is asked for. An empty selection is the site total (no `nodeIds`); that is the only case
 * that may send none. A selection waits for the hierarchy, and when no selected source maps to a hierarchy
 * node (device outside the tree, unknown or empty node) the answer is `empty`, never the site total.
 * `resolveGadgetSources` already dropped descendants of a selected ancestor, so the ids never overlap.
 */
export function costTarget(
  selected: boolean,
  sources: ResolvedGadgetSources,
  hierarchy: HierarchyResponse | null | undefined,
  hierarchyPending: boolean,
): CostTarget {
  if (!selected)
    return { state: 'ready', ids: sources.groups ? sources.groups.map((g) => g.selectionId) : [] };
  if (hierarchyPending) return { state: 'loading' };
  if (!hierarchy || !sources.groups) return { state: 'empty' };
  const nodeOf = new Map(
    hierarchy.nodes.filter((n) => n.deviceId).map((n) => [n.deviceId as string, n.id]),
  );
  const ids = sources.groups.flatMap((g) => {
    if (g.mode === 'unknown' || g.mode === 'empty') return [];
    const id = g.mode === 'device' ? nodeOf.get(g.selectionId) : g.selectionId;
    return id ? [id] : [];
  });
  return ids.length ? { state: 'ready', ids: [...new Set(ids)] } : { state: 'empty' };
}

/** `costTarget` for a gadget document, reading the hierarchy. `ids` keeps its identity while its content holds. */
export function useCostTarget(doc: GadgetDoc, sources: ResolvedGadgetSources) {
  const h = useHierarchy();
  const target = costTarget(doc.sources.length > 0, sources, h.data, !!h.isPending);
  const idsKey = target.state === 'ready' ? JSON.stringify(target.ids) : '[]';
  const ids = useMemo(() => JSON.parse(idsKey) as string[], [idsKey]);
  const state = target.state;
  // A failed hierarchy request with sources selected is an error (with Retry), not "no meters to price".
  const failed = doc.sources.length > 0 && h.isError;
  return {
    h,
    target: useMemo(() => ({ state }), [state]),
    ids,
    failed: failed
      ? {
          message:
            h.error instanceof Error ? h.error.message : 'The hierarchy could not be loaded.',
          retry: () => void h.refetch(),
        }
      : null,
  };
}
