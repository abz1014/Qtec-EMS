import { useMemo } from 'react';
import type { TrendBatchResponse, TrendPoint } from '@qtech-ems/contracts';
import { maxDemandScope } from '@/features/dashboards/gadgets/DemandMdi';
import type { HierarchyIndex } from '@/shared/hierarchy/model';
import { resolveSources } from '@/shared/hierarchy/resolveSources';
import { useTrendBatch } from './v2/batch';

const BUCKET_MS = { '1m': 60_000, '1h': 3_600_000, '1d': 86_400_000 } as const;
const MINUTES_OF_A_DAY = 1500;

/** The start of the bucket of this answer that runs past `end`, or null. */
function cutBucket(data: TrendBatchResponse | undefined, end: number): number | null {
  const size = data ? BUCKET_MS[data.resolution] : 0;
  for (const s of data?.series ?? [])
    for (const p of s.points) {
      const t = Date.parse(p.ts);
      if (t < end && t + size > end) return t;
    }
  return null;
}

/** Finer points as one: the highest reading and the average of the good ones. */
function peakOf(points: readonly TrendPoint[]): TrendPoint | null {
  const read = points.filter((p) => p.max !== null);
  if (read.length === 0) return null;
  const n = read.reduce((a, p) => a + p.nGood, 0);
  return {
    ...read[0]!,
    max: Math.max(...read.map((p) => p.max!)),
    avg: n > 0 ? read.reduce((a, p) => a + (p.avg ?? 0) * p.nGood, 0) / n : null,
    nGood: n,
  };
}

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
  const ids = scope?.ids ?? [];
  const seriesOf = () => ids.map((id) => `dev:${id}:p_total`).join(',');
  // nothing after the retirement date may count: the API is asked only up to it
  const end = scope?.to ?? to;
  const q = useTrendBatch(seriesOf(), from, end, { live: false, enabled: ids.length > 0 });
  // the API gives a bucket whole: the one holding the date is read again, finer, up to the date (as the peak cards)
  const cut = end < to ? cutBucket(q.data, end) : null;
  const fine = useTrendBatch(seriesOf(), cut ?? end, end, {
    live: false,
    enabled: ids.length > 0 && cut !== null,
    maxPoints: MINUTES_OF_A_DAY,
  });
  const loading = q.isLoading || (cut !== null && fine.isLoading);
  const failed = q.isError || fine.isError;
  return useMemo(() => {
    if (!scope) return null;
    const read = ids.length && !loading ? (q.data?.series ?? []) : [];
    const at = read.map((s, i) => {
      const points = new Map(s.points.map((p) => [Date.parse(p.ts), p]));
      if (cut !== null) {
        const part = peakOf(fine.data?.series[i]?.points ?? []);
        if (part) points.set(cut, { ...part, ts: new Date(cut).toISOString() });
        else points.delete(cut);
      }
      return points;
    });
    const times = [...new Set(at.flatMap((m) => [...m.keys()]))]
      .filter((t) => t < end)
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
      ids.length > 1
        ? `Sum of the ${ids.length} meters’ peaks: an upper bound of the coincident peak.`
        : null;
    const data: TrendBatchResponse | undefined = read[0]
      ? { ...q.data!, series: [{ ...read[0], points }] }
      : undefined;
    return {
      data,
      note: [scope.note, bound].filter(Boolean).join(' ') || null,
      isLoading: loading,
      isError: failed,
    };
    // `ids` is `scope.ids`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, q.data, fine.data, cut, end, loading, failed]);
}
