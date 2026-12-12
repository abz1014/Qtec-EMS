import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ReportModel, ReportParams } from '@qtech-ems/contracts';
import { useActiveSite } from '@/shared/site';
import { ApiError } from '@/shared/api/client';
import { reportErrorText, reportParams, reportsApi } from './api';
import type { ReportTemplate } from './templates';
import type { RunParams } from './useEnergyReport';

export type ServerReportState =
  | { state: 'loading'; /** Waiting out a 429 before the one automatic retry. */ waiting: boolean }
  | { state: 'error'; message: string; retry: () => void }
  | { state: 'ready'; model: ReportModel; params: ReportParams };

const DEFAULT_RETRY_AFTER_S = 10;
const MAX_RETRY_AFTER_S = 30;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Generates a report of templates 2 to 6 on the server (`POST /reports/preview`). One Generate click is one
 * request: the answer is kept for the run and never refetched, so what is on screen is what Save stores.
 * The server allows one preview per user at a time (a slow earlier preview may still be running after Back):
 * on a 429 the request is repeated once after the server's `Retry-After` (else about 10 s); a second refusal
 * shows the server's text as the error message.
 */
export function useServerReport(tpl: ReportTemplate, run: RunParams): ServerReportState {
  const { siteId } = useActiveSite();
  // Fixed when the run starts: a site that resolves a moment later must not make a second request.
  const [params] = useState(() => reportParams(tpl, run, siteId));
  const [waiting, setWaiting] = useState(false);
  const q = useQuery({
    queryKey: ['report-preview', run.id] as const,
    // No abort signal: leaving the page must not cancel the request and send a second one when the page is
    // shown again (React strict mode in development). The server ends a preview by itself within 10 s.
    queryFn: async () => {
      try {
        return await reportsApi.preview(params);
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 429) throw e;
        setWaiting(true);
        const s = Math.min(e.retryAfterS ?? DEFAULT_RETRY_AFTER_S, MAX_RETRY_AFTER_S);
        await sleep(s * 1000);
        setWaiting(false);
        return reportsApi.preview(params);
      }
    },
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const refetch = q.refetch;
  const busy = q.isFetching && !q.data;
  return useMemo((): ServerReportState => {
    // A retry in flight shows the wait line again, whatever the last answer was.
    if (busy) return { state: 'loading', waiting };
    if (q.isError)
      return {
        state: 'error',
        message: reportErrorText(q.error),
        retry: () => void refetch({ cancelRefetch: false }),
      };
    if (!q.data) return { state: 'loading', waiting };
    return { state: 'ready', model: q.data, params };
  }, [busy, waiting, q.isError, q.error, q.data, params, refetch]);
}
