import { useQueries } from '@tanstack/react-query';
import { toSiteIso } from '@qtech-ems/contracts';
import { api } from '@/shared/api/client';
import type { Trend } from '@/shared/api/types';

/** The detail reads finer data than the tile: up to 1 500 points per meter. */
export const DETAIL_MAX_POINTS = 1500;

/** One trend per device over [from, to). An empty id list fetches nothing and counts as ready. */
export function useTrendSets(ids: string[], measurement: string, from: number, to: number) {
  const f = toSiteIso(from);
  const t = toSiteIso(to);
  const results = useQueries({
    queries: ids.map((id) => ({
      queryKey: ['detail-trend', id, measurement, f, t, DETAIL_MAX_POINTS] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.trend(id, measurement, { from: f, to: t, maxPoints: DETAIL_MAX_POINTS }, signal),
      refetchInterval: 60_000,
    })),
  });
  return results as Array<{
    data: Trend | undefined;
    isPending: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => unknown;
  }>;
}

export const RESOLUTION_WORD: Record<string, string> = {
  '1m': '1-minute',
  '1h': 'hourly',
  '1d': 'daily',
};
