import { useMemo } from 'react';
import type { TrendBatchResponse, TrendPoint } from '@qtech-ems/contracts';
import { maxDemandScope } from '@/features/dashboards/gadgets/DemandMdi';
import type { HierarchyIndex } from '@/shared/hierarchy/model';
import { resolveSources } from '@/shared/hierarchy/resolveSources';
import { useTrendBatch } from './v2/batch';

/**
 * Demand of a node whose incomer is missing (F-11, owner decision 2026-12-26), by the dashboard's rule
 * (`maxDemandScope`): the incomer's own up to its retirement date, none after it, none without a date. Returns null
 * for a node that is not missing one: its trend is read as ever. Several meters are added, as on the peak cards.
 */
export function useIncomerDemand(
  index: HierarchyIndex | null | undefined,
  nodeId: string | undefined,
  from: number,
  to: number,
) {
  const scope = useMemo(() => {
    if (!index || !nodeId) return null;
    const source = resolveSources([nodeId], index)[0];
    return source?.incomerMissing ? maxDemandScope([source], [], from, to) : null;
  }, [index, nodeId, from, to]);
  const series = (scope?.ids ?? []).map((id) => `device:${id}:p_total`).join(',');
  const q = useTrendBatch(series, from, to, { live: false, enabled: series.length > 0 });
  return useMemo(() => {
    if (!scope) return null;
    const read = series ? (q.data?.series ?? []) : [];
    const at = read.map((s) => new Map(s.points.map((p) => [Date.parse(p.ts), p])));
    const times = [...new Set(at.flatMap((m) => [...m.keys()]))]
      .filter((t) => t < scope.to)
      .sort((a, b) => a - b);
    // one meter's missing bucket leaves no sum
    const add = (t: number, field: 'avg' | 'max') => {
      const v = at.map((m) => m.get(t)?.[field] ?? null);
      return v.some((x) => x === null) ? null : v.reduce<number>((a, x) => a + x!, 0);
    };
    const points: TrendPoint[] = times.map((t) => ({
      ...at.find((m) => m.has(t))!.get(t)!,
      avg: add(t, 'avg'),
      max: add(t, 'max'),
    }));
    const bound =
      scope.ids.length > 1
        ? `Sum of the ${scope.ids.length} meters’ peaks: an upper bound of the coincident peak.`
        : null;
    const data: TrendBatchResponse | undefined = read[0]
      ? { ...q.data!, series: [{ ...read[0], points }] }
      : undefined;
    return {
      data,
      note: [scope.note, bound].filter(Boolean).join(' ') || null,
      isLoading: series.length > 0 && q.isLoading,
      isError: q.isError,
    };
  }, [scope, series, q.data, q.isLoading, q.isError]);
}
