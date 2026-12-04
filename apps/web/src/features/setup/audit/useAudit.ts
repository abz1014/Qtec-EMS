import { useInfiniteQuery } from '@tanstack/react-query';
import type { AuditPage } from '@qtech-ems/contracts';
import { ApiError, buildUrl, notifyUnauthorized, request } from '@/shared/api/client';
import type { AuditQueryParams } from './auditQuery';

export const AUDIT_PAGE_SIZE = 100;

/** Keyset-paged GET /audit, newest first (`nextBefore` is the cursor of the next page). */
export function useAudit(params: AuditQueryParams) {
  return useInfiniteQuery({
    queryKey: ['audit', params] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      request<AuditPage>(
        '/audit',
        { ...params, limit: AUDIT_PAGE_SIZE, before: pageParam },
        { signal },
      ),
    getNextPageParam: (last) => last.nextBefore ?? undefined,
  });
}

/** URL of GET /audit/export for the filters (no paging parameters). */
export const auditExportUrl = (params: AuditQueryParams) => buildUrl('/audit/export', params);

/** Downloads the CSV export of the filtered log. Throws the API message on failure. */
export async function downloadAuditCsv(params: AuditQueryParams, fileName: string): Promise<void> {
  const res = await fetch(auditExportUrl(params), {
    credentials: 'same-origin',
    headers: { Accept: 'text/csv' },
  });
  if (!res.ok) {
    let msg = `Export failed (HTTP ${res.status})`;
    try {
      const b = (await res.json()) as { message?: string };
      if (b.message) msg = b.message;
    } catch {
      /* not JSON */
    }
    const err = new ApiError(res.status, null, msg);
    if (res.status === 401) notifyUnauthorized(err);
    throw err;
  }
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
