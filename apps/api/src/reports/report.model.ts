import type {
  PeriodCut,
  ReportFormat,
  ReportModel,
  ReportParams,
  ReportTemplateId,
} from '@qtech-ems/contracts';

export type { ReportModel };

/** A failure whose text is safe to show the user (it ends in `report_run.error` and the audit row). */
export class ReportError extends Error {
  constructor(
    message: string,
    /** The HTTP status a synchronous caller (preview) answers with. */
    readonly status: 422 | 400 | 500 = 422,
  ) {
    super(message);
    this.name = 'ReportError';
  }
}

/** A cap was hit: the module answers 429 with `Retry-After: retryAfterSeconds`. */
export class ReportRateLimitError extends Error {
  readonly status = 429 as const;
  constructor(
    message: string,
    readonly retryAfterSeconds: number,
  ) {
    super(message);
    this.name = 'ReportRateLimitError';
  }
}

/**
 * What a template may call. Templates reach existing services only through small ports like this; B5.4t and
 * B5.5 extend this interface with their own (`interface EnergyPorts extends ReportPorts`) and the module passes
 * the full object. Method syntax keeps those extensions assignable here.
 */
export interface ReportPorts {
  /** Epoch ms; the clock the templates and the runner share (tests fake it). */
  now(): number;
  /**
   * The production calendar of the site as the period cut (F-1c): reports cut their days and months on it. Optional:
   * without it a report is cut at site midnight, as before (tests that fake the ports need not provide it).
   */
  productionCut?(siteId: string | undefined, signal: AbortSignal): Promise<PeriodCut>;
  /**
   * The note lines on held energy readings (C-1) for the meters, counters and period of a report; none on SQL
   * Server. Optional, like `productionCut`, for tests that fake the ports.
   */
  heldNotes?(
    q: { deviceIds: readonly string[]; tagKeys: readonly string[]; from: number; to: number },
    signal: AbortSignal,
  ): Promise<string[]>;
}

/** Who asked, for the model's `generatedBy`. */
export interface ReportRequester {
  id: string;
  /** Display name (the model's `generatedBy`). */
  name: string;
  /** Login name, for the audit row of a failed run; falls back to `name`. */
  username?: string;
}

export interface ReportTemplate<P extends ReportPorts = ReportPorts> {
  readonly id: ReportTemplateId;
  readonly label: string;
  readonly description: string;
  /**
   * Builds the model. It never throws a bare string; user-facing failures are `ReportError`. It must stop
   * work when `signal` aborts (the runner times a run out after 60 s, a preview after 10 s). Templates must
   * pass `signal` to their queries: the runner keeps its queue busy until a timed-out build settles (at most
   * one more timeout), so a build that ignores it holds up every later run.
   */
  build(
    ports: P,
    params: ReportParams,
    signal: AbortSignal,
    requester?: ReportRequester,
  ): Promise<ReportModel>;
}

/** Turns a model into file bytes. */
export interface ReportRenderer {
  readonly format: ReportFormat;
  readonly contentType: string;
  readonly extension: string;
  render(model: ReportModel, opts: RenderOptions): Promise<Buffer>;
}

export interface RenderOptions {
  signal?: AbortSignal;
  /** Gives the event loop a turn; renderers call it every `YIELD_EVERY_ROWS` rows. */
  yieldToLoop?: () => Promise<void>;
}

export const YIELD_EVERY_ROWS = 500;

/** Lets pending I/O (HTTP, the alarm engine tick) run before more synchronous work. */
export const yieldToEventLoop = (): Promise<void> => new Promise((r) => setImmediate(r));

/** Throws if the run was aborted (timeout). */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted)
    throw signal.reason instanceof Error
      ? signal.reason
      : new ReportError('The report was stopped.');
}

/** Table rows of a model: the number the row cap counts (the total row and sub-tables are not rows). */
export const modelRowCount = (m: ReportModel): number => m.table.rows.length;

export const ROW_CAP_TEXT =
  'This report has more than 10 000 rows. Choose a shorter period, a coarser rollup or fewer sources.';
/** A PDF is for reading: about 2 000 rows at most (owner answer 17); Excel and CSV keep the shared 10 000. */
export const REPORT_PDF_MAX_ROWS = 2000;
export const PDF_ROW_CAP_TEXT =
  'This report has too many rows for a PDF (more than 2 000). Use Excel or CSV for the full data, or choose a shorter period or a coarser rollup.';
export const SIZE_CAP_TEXT =
  'The file is larger than 20 MB. Choose a shorter period or fewer sources.';
export const FORMAT_UNAVAILABLE_TEXT = 'This format is not available';
export const RESTART_TEXT = 'Interrupted by an API restart. Run it again.';
