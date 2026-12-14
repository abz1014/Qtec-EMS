import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReportFormat, ReportParams } from '@qtech-ems/contracts';
import { reportsApi } from './api';
import {
  FILE_FAILED_TEXT,
  FORMAT_SHORT,
  POLL_TIMEOUT_TEXT,
  fileErrorText,
  pollRun,
  saveBlob,
} from './reportFiles';

export const REPORT_RUNS_KEY = ['report-runs'] as const;
export const REPORT_TEMPLATES_KEY = ['report-templates'] as const;

/** The templates the server offers: the formats it can make now and how long it keeps a file. */
export function useReportTemplates() {
  return useQuery({
    queryKey: REPORT_TEMPLATES_KEY,
    queryFn: async ({ signal }) => {
      const t = await reportsApi.templates(signal);
      if (!Array.isArray(t)) throw new Error('The template list is not readable');
      return t;
    },
    staleTime: 60_000,
    retry: false,
  });
}

export type DownloadState =
  | { kind: 'idle' }
  | { kind: 'busy'; format: ReportFormat }
  | { kind: 'ready'; name: string }
  | { kind: 'error'; message: string };

/** The line under the toolbar: "Preparing PDF…", "Ready: <file>" or the error. Empty until a file is asked for. */
export function downloadText(s: DownloadState): string | null {
  if (s.kind === 'busy') return `Preparing ${FORMAT_SHORT[s.format]}…`;
  if (s.kind === 'ready') return `Ready: ${s.name}`;
  if (s.kind === 'error') return s.message;
  return null;
}

/**
 * Asks the server for a file of the report (`POST /reports/runs`), waits for it (2 s polls, 90 s at most) and
 * saves it. `formats` is what the server said it can make, so the menu never offers more.
 */
export function useReportDownload(params: ReportParams | null) {
  const qc = useQueryClient();
  const tpl = useReportTemplates();
  const formats: ReportFormat[] = tpl.data?.find((t) => t.id === params?.template)?.formats ?? [];
  const [state, setState] = useState<DownloadState>({ kind: 'idle' });
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const request = useCallback(
    async (format: ReportFormat) => {
      if (!params) return;
      abort.current?.abort();
      const ac = new AbortController();
      abort.current = ac;
      setState({ kind: 'busy', format });
      try {
        const queued = await reportsApi.submit(params, format, ac.signal);
        void qc.invalidateQueries({ queryKey: REPORT_RUNS_KEY });
        const res = await pollRun(() => reportsApi.run(queued.id, ac.signal), {
          signal: ac.signal,
        });
        void qc.invalidateQueries({ queryKey: REPORT_RUNS_KEY });
        if (res.kind === 'timeout') return setState({ kind: 'error', message: POLL_TIMEOUT_TEXT });
        if (res.kind === 'failed')
          return setState({ kind: 'error', message: res.run.error ?? FILE_FAILED_TEXT });
        const blob = await reportsApi.file(res.run.id, ac.signal);
        const name = res.run.fileName ?? `report.${format}`;
        saveBlob(name, blob);
        setState({ kind: 'ready', name });
      } catch (e) {
        if (ac.signal.aborted) return;
        setState({ kind: 'error', message: fileErrorText(e) });
      }
    },
    [params, qc],
  );
  return { formats, state, request, busy: state.kind === 'busy' };
}
