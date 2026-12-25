import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  EnergyReviewRequest,
  EnergyReviewResult,
  HeldEnergy,
  HeldEnergyDetail,
  HeldEnergyPage,
} from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';

/** Held energy readings (Max kW guard, C-1; API of job MK-3). */

export const HELD_KEY = 'energy-held';
const REFRESH_MS = 60_000;
const PAGE_SIZE = 200;
/** A decision normally waits about 15 minutes for the recount; a week of decisions covers one that is late. */
const PENDING_LOOKBACK_MS = 7 * 24 * 3_600_000;

export type HeldFilter = {
  siteId?: string;
  deviceId?: string;
  from?: string;
  to?: string;
};

/** Every page of a list: the API is newest first and the screen needs the oldest first and exact counts. */
async function fetchAll(
  path: string,
  query: Record<string, string | undefined>,
  signal: AbortSignal,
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

/** The jumps waiting for a decision. `from`/`to` filter the time of the later reading. */
export function useOpenHeld(filter: HeldFilter = {}, enabled = true) {
  return useQuery({
    queryKey: [HELD_KEY, 'open', filter] as const,
    queryFn: ({ signal }) => fetchAll('/energy-guard/held', { status: 'open', ...filter }, signal),
    enabled,
    retry: false,
    staleTime: REFRESH_MS / 2,
    refetchInterval: REFRESH_MS,
  });
}

/** Decided jumps the totals do not show yet. */
export function usePendingHeld(siteId?: string) {
  return useQuery({
    queryKey: [HELD_KEY, 'pending', siteId ?? ''] as const,
    queryFn: async ({ signal }) => {
      const from = new Date(Date.now() - PENDING_LOOKBACK_MS).toISOString();
      const items = await fetchAll('/energy-guard/reviews', { siteId, from }, signal);
      return items.filter((i) => ['pending', 'late'].includes(i.review!.totals.status));
    },
    retry: false,
    staleTime: REFRESH_MS / 2,
    refetchInterval: REFRESH_MS,
  });
}

/** One page of the log of decisions, newest first. `from`/`to` filter the time of the decision. */
export function useReviewLog(filter: HeldFilter, page: number) {
  return useQuery({
    queryKey: [HELD_KEY, 'log', filter, page] as const,
    queryFn: ({ signal }) =>
      request<HeldEnergyPage>('/energy-guard/reviews', { ...filter, page }, { signal }),
    retry: false,
    refetchInterval: REFRESH_MS,
  });
}

export function useHeldDetail(id: string) {
  return useQuery({
    queryKey: [HELD_KEY, 'detail', id] as const,
    queryFn: ({ signal }) =>
      request<HeldEnergyDetail>(`/energy-guard/held/${encodeURIComponent(id)}`, undefined, {
        signal,
      }),
    retry: false,
    // the values on screen are the ones that are sent: they change only when the person asks
    refetchOnWindowFocus: false,
    refetchInterval: (q) =>
      ['pending', 'late'].includes(q.state.data?.review?.totals.status ?? '') ? REFRESH_MS : false,
  });
}

export function useReviewHeld(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: EnergyReviewRequest) =>
      request<EnergyReviewResult>(
        `/energy-guard/held/${encodeURIComponent(id)}/review`,
        undefined,
        {
          method: 'POST',
          body: JSON.stringify(body),
          headers: { 'Content-Type': 'application/json' },
        },
      ),
    // the lists change after a decision; after a refusal the screen says what to reload
    onSuccess: () => qc.invalidateQueries({ queryKey: [HELD_KEY] }),
  });
}
