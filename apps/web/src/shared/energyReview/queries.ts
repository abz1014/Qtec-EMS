import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  EnergyReviewRequest,
  HeldEnergy,
  HeldEnergyDetail,
  HeldEnergyPage,
} from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';

/** Held energy readings (Max kW guard, C-1; API of job MK-3). */

export const HELD_KEY = 'energy-held';
const REFRESH_MS = 60_000;
const PAGE_SIZE = 200;
/** A decision is waiting for the recount at most 15 minutes; a day of decisions covers a recount that is late. */
const PENDING_LOOKBACK_MS = 24 * 3_600_000;

type Filter = { siteId?: string; from?: string };

/** Every page of a list: the API is newest first and the screen needs the oldest first and exact counts. */
async function fetchAll(
  path: string,
  query: Record<string, string | undefined>,
  signal?: AbortSignal,
) {
  const items: HeldEnergy[] = [];
  for (let page = 1; ; page++) {
    const res = await request<HeldEnergyPage>(
      path,
      { ...query, page, pageSize: PAGE_SIZE },
      { signal },
    );
    items.push(...res.items);
    if (res.items.length === 0 || items.length >= res.total) return items;
  }
}

/** The jumps waiting for a decision. */
export function useOpenHeld(filter: Filter = {}, enabled = true) {
  return useQuery({
    queryKey: [HELD_KEY, 'open', filter.siteId ?? ''] as const,
    queryFn: ({ signal }) =>
      fetchAll('/energy-guard/held', { status: 'open', siteId: filter.siteId }, signal),
    enabled,
    retry: false,
    staleTime: REFRESH_MS / 2,
    refetchInterval: REFRESH_MS,
  });
}

/** Decided jumps the totals do not show yet. */
export function usePendingHeld(filter: Filter = {}, enabled = true) {
  return useQuery({
    queryKey: [HELD_KEY, 'pending', filter.siteId ?? ''] as const,
    queryFn: async ({ signal }) => {
      const from = new Date(Date.now() - PENDING_LOOKBACK_MS).toISOString();
      const items = await fetchAll(
        '/energy-guard/reviews',
        { siteId: filter.siteId, from },
        signal,
      );
      return items.filter((i) => i.review?.totals.status === 'pending');
    },
    enabled,
    retry: false,
    staleTime: REFRESH_MS / 2,
    refetchInterval: REFRESH_MS,
  });
}

/** One page of the log of decisions, newest first. */
export function useReviewLog(siteId: string | undefined, page: number) {
  return useQuery({
    queryKey: [HELD_KEY, 'log', siteId ?? '', page] as const,
    queryFn: ({ signal }) =>
      request<HeldEnergyPage>('/energy-guard/reviews', { siteId, page }, { signal }),
    retry: false,
    refetchInterval: REFRESH_MS,
  });
}

export function useHeldDetail(id: string | null) {
  return useQuery({
    queryKey: [HELD_KEY, 'detail', id] as const,
    queryFn: ({ signal }) =>
      request<HeldEnergyDetail>(`/energy-guard/held/${encodeURIComponent(id!)}`, undefined, {
        signal,
      }),
    enabled: id !== null,
    retry: false,
  });
}

export function useReviewHeld(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: EnergyReviewRequest) =>
      request<HeldEnergy>(`/energy-guard/held/${encodeURIComponent(id)}/review`, undefined, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
      }),
    // also after a refusal: "already reviewed" means the lists on screen are old
    onSettled: () => qc.invalidateQueries({ queryKey: [HELD_KEY] }),
  });
}
