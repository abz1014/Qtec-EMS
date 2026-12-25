import type { UtilityBillingResponse } from '@qtech-ems/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { errorText } from '@/features/account/errors';
import { ApiError, NoNetworkError, request } from '@/shared/api/client';
import { useActiveSite } from '@/shared/site';

export const billingKey = (siteId: string | undefined) => ['billing', siteId] as const;

const base = (siteId: string) => `/billing/sites/${encodeURIComponent(siteId)}`;

export function useBilling(siteId: string | undefined) {
  return useQuery({
    queryKey: billingKey(siteId),
    queryFn: ({ signal }) => request<UtilityBillingResponse>(base(siteId!), undefined, { signal }),
    enabled: !!siteId,
    retry: false,
  });
}

export interface Write {
  method: 'POST' | 'PUT' | 'DELETE';
  /** Below the site, e.g. `/connections/c1/bill-dates`. */
  path: string;
  body?: unknown;
}

/** Every billing route answers with the site's new state, which replaces the cached one. */
export function useBillingWrite(siteId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ method, path, body }: Write) =>
      request<UtilityBillingResponse>(`${base(siteId)}${path}`, undefined, {
        method,
        // no JSON header without a body: the server answers 400 to that
        ...(body === undefined
          ? {}
          : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
      }),
    onSuccess: (state) => {
      qc.setQueryData(billingKey(siteId), state);
      // the contract figure of the gauges and of Limits and targets is the sanctioned load
      void qc.invalidateQueries({ queryKey: ['site-settings', siteId] });
    },
  });
}

/** True when the site has exactly one utility connection: its sanctioned load is then the contract figure. */
export function useSingleConnection(): boolean {
  const { siteId } = useActiveSite();
  return useBilling(siteId).data?.connections.length === 1;
}

export const NOT_CONFIRMED =
  'The server did not confirm the save. It may or may not have been saved. ' +
  'Reload the page and check before you save again.';

const NOT_CONFIRMED_DELETE =
  'The server did not confirm the delete. It may or may not have been deleted. ' +
  'Reload the page and check before you try again.';

export interface Failed {
  connectionId?: string;
  /** The revision that was sent; absent for bill dates and a new connection. */
  sent?: number;
  deleting?: boolean;
  /** The write was on a bill date, which engineers may change too. */
  dates?: boolean;
  /** Called when somebody else's change was said: the next save then replaces it knowingly. */
  onStale?: (revision: number) => void;
}

/**
 * The words for a failed write. A 409 has no code, so the state is read again: a changed revision of the connection
 * means somebody else saved first; otherwise the server's own message (a name, date or meter already taken) is right.
 * A 500 may be a change that was saved but not shown, so the state is read again then too.
 */
export function useWriteProblem(siteId: string) {
  const qc = useQueryClient();
  return async (e: unknown, failed: Failed = {}): Promise<string> => {
    const refresh = () => {
      void qc.invalidateQueries({ queryKey: ['site-settings', siteId] });
      return qc.refetchQueries({ queryKey: billingKey(siteId) });
    };
    const notConfirmed = failed.deleting ? NOT_CONFIRMED_DELETE : NOT_CONFIRMED;
    if (e instanceof NoNetworkError) return e.message;
    // no answer at all, or one from something in between
    if (!(e instanceof ApiError) || [502, 503, 504].includes(e.status)) {
      void refresh();
      return notConfirmed;
    }
    if (e.status === 403) {
      return failed.dates
        ? 'Only engineers and administrators can change bill dates.'
        : 'Only administrators can change this.';
    }
    if (e.status === 500) {
      await refresh();
      return e.body?.message?.includes('was saved') ? e.body.message : notConfirmed;
    }
    if (e.status !== 409 && e.status !== 404) return errorText(e);
    await refresh();
    const now = qc
      .getQueryData<UtilityBillingResponse>(billingKey(siteId))
      ?.connections.find((c) => c.id === failed.connectionId);
    if (e.status === 409 && now && failed.sent !== undefined && now.revision !== failed.sent) {
      failed.onStale?.(now.revision);
      const start = 'Somebody else saved this connection while you were working, so ';
      return failed.deleting
        ? `${start}nothing was deleted. The page now shows their values: check them, then press ` +
            'Yes, delete again, or Keep.'
        : `${start}nothing was saved. What you typed is still here. The page now shows their ` +
            'values: check them, then press Save again to replace theirs, or Cancel to keep them.';
    }
    return errorText(e);
  };
}
