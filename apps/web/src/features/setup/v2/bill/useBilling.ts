import type { UtilityBillingResponse } from '@qtech-ems/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { errorText } from '@/features/account/errors';
import { ApiError, request } from '@/shared/api/client';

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
    onSuccess: (state) => qc.setQueryData(billingKey(siteId), state),
  });
}

/**
 * The words for a failed write. A 409 has no code, so the state is read again: a changed revision of the connection
 * means somebody else saved first; otherwise the server's own message (a name, date or meter already taken) is right.
 * A 500 may be a change that was saved but not shown, so the state is read again then too.
 */
export function useWriteProblem(siteId: string) {
  const qc = useQueryClient();
  return async (
    e: unknown,
    connectionId?: string,
    sentRevision?: number,
    deleting?: boolean,
  ): Promise<string> => {
    if (!(e instanceof ApiError) || ![404, 409, 500].includes(e.status)) return errorText(e);
    await qc.refetchQueries({ queryKey: billingKey(siteId) });
    const now = qc
      .getQueryData<UtilityBillingResponse>(billingKey(siteId))
      ?.connections.find((c) => c.id === connectionId);
    if (e.status === 409 && now && sentRevision !== undefined && now.revision !== sentRevision) {
      const start = 'Somebody else saved this connection while you were working, so ';
      return deleting
        ? `${start}nothing was deleted. The page now shows their values: check them, then press ` +
            'Yes, delete again, or Keep.'
        : `${start}nothing was saved. What you typed is still here. The page now shows their ` +
            'values: check them, then press Save again to replace theirs, or Cancel to keep them.';
    }
    return errorText(e);
  };
}
