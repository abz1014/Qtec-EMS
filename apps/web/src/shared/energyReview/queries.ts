import { useQuery } from '@tanstack/react-query';
import type { HeldEnergyPage } from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';

/** Held energy readings (Max kW guard, C-1; API of job MK-3). */

export const HELD_KEY = 'energy-held';

export const REFRESH_MS = 60_000;

type Query = Record<string, string | number | undefined>;

export const getPage = (path: string, query: Query, signal: AbortSignal) =>
  request<HeldEnergyPage>(path, query, { signal });

export const often = {
  retry: false,
  staleTime: REFRESH_MS / 2,
  refetchInterval: REFRESH_MS,
} as const;

/** How many jumps wait for a decision: one row is asked for, the total is what counts. */
export function useHeldCount(): number | undefined {
  const q = useQuery({
    queryKey: [HELD_KEY, 'count'] as const,
    queryFn: ({ signal }) => getPage('/energy-guard/held', { status: 'open', pageSize: 1 }, signal),
    ...often,
  });
  // an old count, above all an old "none", is not kept when the next look fails
  return q.isError ? undefined : q.data?.total;
}

export * from './pageQueries';
