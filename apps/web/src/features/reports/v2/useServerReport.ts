import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ReportModel, ReportParams } from '@qtech-ems/contracts';
import { useActiveSite } from '@/shared/site';
import { reportErrorText, reportParams, reportsApi } from './api';
import type { ReportTemplate } from './templates';
import type { RunParams } from './useEnergyReport';

export type ServerReportState =
  | { state: 'loading' }
  | { state: 'error'; message: string; retry: () => void }
  | { state: 'ready'; model: ReportModel; params: ReportParams };

/**
 * Generates a report of templates 2 to 6 on the server (`POST /reports/preview`). One Generate click is one
 * request: the answer is kept for the run and never refetched, so what is on screen is what Save stores.
 * The server allows one preview per user at a time; its refusal text is passed on as the error message.
 */
export function useServerReport(tpl: ReportTemplate, run: RunParams): ServerReportState {
  const { siteId } = useActiveSite();
  // Fixed when the run starts: a site that resolves a moment later must not make a second request.
  const [params] = useState(() => reportParams(tpl, run, siteId));
  const q = useQuery({
    queryKey: ['report-preview', run.id] as const,
    // No abort signal: leaving the page must not cancel the request and send a second one when the page is
    // shown again (React strict mode in development). The server ends a preview by itself within 10 s.
    queryFn: () => reportsApi.preview(params),
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const refetch = q.refetch;
  return useMemo((): ServerReportState => {
    if (q.isError)
      return { state: 'error', message: reportErrorText(q.error), retry: () => void refetch() };
    if (!q.data) return { state: 'loading' };
    return { state: 'ready', model: q.data, params };
  }, [q.isError, q.error, q.data, params, refetch]);
}
