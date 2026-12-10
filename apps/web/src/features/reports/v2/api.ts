import type { ReportModel, ReportParams } from '@qtech-ems/contracts';
import { ApiError, request } from '@/shared/api/client';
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
