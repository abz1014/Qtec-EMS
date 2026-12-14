import type {
  ReportFormat,
  ReportModel,
  ReportParams,
  ReportRunDto,
  ReportTemplateInfo,
} from '@qtech-ems/contracts';
import { ApiError, buildUrl, notifyUnauthorized, request } from '@/shared/api/client';
import type { ApiErrorBody } from '@/shared/api/types';
import { RETIRED_PREFIX, UNASSIGNED_PREFIX } from '@/shared/hierarchy';
import { toSiteIso } from '@/features/energy/model';
import type { RunParams } from './useEnergyReport';
import type { ReportTemplate } from './templates';

/**
 * Report parameters of one Generate click. The period always goes as an explicit range (`custom`, the end
 * exclusive), so the report is exactly the period the page shows and a saved run says which one it was.
 * Ticked meters go as they are: the server resolves them (empty = the site total, an ancestor wins over its
 * descendants, retired meters are never summed).
 */
export function reportParams(
  tpl: ReportTemplate,
  run: RunParams,
  siteId?: string | null,
): ReportParams {
  return {
    template: tpl.id,
    ...(siteId ? { siteId } : {}),
    sources: run.selection.map((id) =>
      id.startsWith(UNASSIGNED_PREFIX)
        ? { kind: 'device' as const, id: id.slice(UNASSIGNED_PREFIX.length) }
        : {
            kind: 'node' as const,
            id: id.startsWith(RETIRED_PREFIX) ? id.slice(RETIRED_PREFIX.length) : id,
          },
    ),
    period: 'custom',
    from: toSiteIso(run.from),
    to: toSiteIso(run.to),
    rollup: run.rollup,
    compare: false,
    includeQuality: true,
    options: {},
  };
}

/** The server engine's endpoints for the report page. */
export const reportsApi = {
  /** Builds the report in the request and stores nothing. One preview per user at a time (429 otherwise). */
  preview: (params: ReportParams, signal?: AbortSignal) =>
    request<ReportModel>('/reports/preview', undefined, {
      method: 'POST',
      body: JSON.stringify(params),
      headers: { 'Content-Type': 'application/json' },
      signal,
    }),
  /** The templates and the formats the server can make now (the Download menu offers only these). */
  templates: (signal?: AbortSignal) =>
    request<ReportTemplateInfo[]>('/reports/templates', undefined, { signal }),
  /** Queues a file (PDF, Excel or CSV) of the report; the run is polled until it is done. */
  submit: (params: ReportParams, format: ReportFormat, signal?: AbortSignal) =>
    request<ReportRunDto>('/reports/runs', undefined, {
      method: 'POST',
      body: JSON.stringify({ params, format }),
      headers: { 'Content-Type': 'application/json' },
      signal,
    }),
  run: (id: string, signal?: AbortSignal) =>
    request<ReportRunDto>(`/reports/runs/${encodeURIComponent(id)}`, undefined, { signal }),
  /** The caller's own runs, newest first (an engineer or admin sees every run). */
  runs: (limit = 50, signal?: AbortSignal) =>
    request<ReportRunDto[]>('/reports/runs', { limit }, { signal }),
  /** The finished file as bytes. */
  file: async (id: string, signal?: AbortSignal): Promise<Blob> => {
    const res = await fetch(buildUrl(`/reports/runs/${encodeURIComponent(id)}/file`), {
      credentials: 'same-origin',
      signal,
    });
    if (!res.ok) {
      let body: ApiErrorBody | null = null;
      try {
        body = (await res.json()) as ApiErrorBody;
      } catch {
        /* non-JSON error body */
      }
      const err = new ApiError(res.status, body, body?.message ?? `HTTP ${res.status}`);
      if (res.status === 401) notifyUnauthorized(err);
      throw err;
    }
    return res.blob();
  },
};

export const REPORT_SERVICE_DOWN =
  'The report could not be generated: the report service did not answer.';

/**
 * What the page says when a preview fails. A refusal the server explains (429 already running, 422 too large,
 * 403 role) shows the server's own words (400 is a request the page built wrongly: the generic line); anything else is the plain "did not answer" line.
 */
export function reportErrorText(e: unknown): string {
  if (e instanceof ApiError && [403, 422, 429].includes(e.status) && e.body?.message) {
    const m = e.body.message;
    return typeof m === 'string' ? m : REPORT_SERVICE_DOWN;
  }
  return REPORT_SERVICE_DOWN;
}

/** What the API accepts in one request body (Fastify's 1 MiB), less room for the envelope around the document. */
export const SAVE_LIMIT_BYTES = 1_000_000;

export const REPORT_TOO_LARGE_TO_SAVE =
  'This report is too large to save; shorten the period or select fewer meters.';

/** True when the saved item would exceed the API body limit. */
export const tooLargeToSave = (body: unknown): boolean =>
  new TextEncoder().encode(JSON.stringify(body)).length > SAVE_LIMIT_BYTES;
