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
/** Rows on a page of the screen. */
export const LIST_PAGE = 50;
const SCAN_PAGE = 200;
/** A note reads at most 1,000 rows: a wrong Max kW can hold thousands a day. */
const SCAN_PAGES = 5;

export type HeldFilter = {
  siteId?: string;
  deviceId?: string;
  /** Comma separated: any of these meters. */
  deviceIds?: string;
  from?: string;
  to?: string;
};

type Query = Record<string, string | number | undefined>;

const getPage = (path: string, query: Query, signal: AbortSignal) =>
  request<HeldEnergyPage>(path, query, { signal });

const often = { retry: false, staleTime: REFRESH_MS / 2, refetchInterval: REFRESH_MS } as const;

/** How many jumps wait for a decision: one row is asked for, the total is what counts. */
export function useHeldCount(): number | undefined {
  return useQuery({
    queryKey: [HELD_KEY, 'count'] as const,
    queryFn: ({ signal }) => getPage('/energy-guard/held', { status: 'open', pageSize: 1 }, signal),
    ...often,
  }).data?.total;
}

/**
 * One page of the waiting jumps, oldest first. The API lists newest first, so the page is read from the far end:
 * one request for the total and at most two for the rows.
 */
export function useWaitingPage(filter: HeldFilter, page: number) {
  return useQuery({
    queryKey: [HELD_KEY, 'waiting', filter, page] as const,
    queryFn: async ({ signal }) => {
      const query = { status: 'open', ...filter };
      const read = (p: number, pageSize: number) =>
        getPage('/energy-guard/held', { ...query, page: p, pageSize }, signal);
      const { total } = await read(1, 1);
      const shown = Math.min(page, Math.max(1, Math.ceil(total / LIST_PAGE)));
      const end = total - (shown - 1) * LIST_PAGE;
      const start = Math.max(0, end - LIST_PAGE);
      const first = Math.floor(start / LIST_PAGE);
      const rows: HeldEnergy[] = [];
      for (let p = first; p * LIST_PAGE < end; p++)
        rows.push(...(await read(p + 1, LIST_PAGE)).items);
      const items = rows.slice(start - first * LIST_PAGE, end - first * LIST_PAGE).reverse();
      return { items, total, page: shown };
    },
    ...often,
  });
}

/** The waiting jumps for a note. Stops after the first page when there are too many to read. */
export function useOpenScan(filter: HeldFilter) {
  return useQuery({
    queryKey: [HELD_KEY, 'open', filter] as const,
    queryFn: async ({ signal }) => {
      const items: HeldEnergy[] = [];
      for (let page = 1; page <= SCAN_PAGES; page++) {
        const res = await getPage(
          '/energy-guard/held',
          { status: 'open', ...filter, page, pageSize: SCAN_PAGE },
          signal,
        );
        items.push(...res.items);
        if (res.total > SCAN_PAGES * SCAN_PAGE) return { items, truncated: true };
        if (res.items.length === 0 || items.length >= res.total) break;
      }
      return { items, truncated: false };
    },
    ...often,
  });
}

/**
 * Decided jumps the totals do not show yet, however long ago they were decided. The API cannot filter the log by
 * that, so the newest 1,000 decisions are read.
 */
export function usePendingScan(siteId?: string) {
  return useQuery({
    queryKey: [HELD_KEY, 'pending', siteId ?? ''] as const,
    queryFn: async ({ signal }) => {
      const items: HeldEnergy[] = [];
      for (let page = 1; page <= SCAN_PAGES; page++) {
        const res = await getPage(
          '/energy-guard/reviews',
          { siteId, page, pageSize: SCAN_PAGE },
          signal,
        );
        items.push(...res.items);
        if (res.items.length === 0 || items.length >= res.total) break;
      }
      return items.filter((i) => ['pending', 'late'].includes(i.review!.totals.status));
    },
    ...often,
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
