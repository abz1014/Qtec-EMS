import { randomUUID } from 'node:crypto';
import {
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  UnprocessableEntityException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import {
  REPORT_MAX_RUN_ROWS,
  REPORT_PREVIEW_TEMPLATES,
  REPORT_TEMPLATE_IDS,
  ReportModelSchema,
  ReportParamsBaseSchema,
  ReportParamsSchema,
  ReportPreviewRequestSchema,
  ReportRunRequestSchema,
  estimateReportRows,
  hasPermission,
  type ReportFormat,
  type ReportModel,
  type ReportParams,
  type ReportRunDto,
  type ReportTemplateInfo,
  type Role,
} from '@qtech-ems/contracts';
import { ReportRunRepository, type ReportRunRecord } from '../app-db/reports.repositories';
import { AuditService } from '../auth/audit.service';
import type { AuthedRequest, AuthUser } from '../auth/auth.guard';
import { formatIssues } from '../common/zod';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { REPORT_FILE_NAME, REPORT_CONTENT_TYPES } from './report-files';
import { ReportPortsService } from './report-ports.service';
import {
  FORMAT_UNAVAILABLE_TEXT,
  ReportError,
  ReportRateLimitError,
  modelRowCount,
  type ReportRenderer,
  type ReportRequester,
} from './report.model';
import { REPORT_GENERIC_FAILURE_TEXT, ReportRunner } from './report-runner.service';
import { csvRenderer } from './render/csv';
import { pdfRenderer } from './render/pdf';
import { xlsxRenderer } from './render/xlsx';
import { withPeriodNote, type ReportDataPorts } from './templates/report-scope';
import { alarmSummaryTemplate } from './templates/alarm-summary';
import { co2Template } from './templates/co2';
import { dataHealthTemplate } from './templates/data-health';
import { demandMdiTemplate } from './templates/demand-mdi';
import { energyUsageTemplate } from './templates/energy-usage';
import { powerFactorTemplate } from './templates/power-factor';
import { createReportRegistry } from './templates/registry';

/** A preview answers within this time, or it is stopped (its database queries are cancelled) with a 422. */
export const REPORT_PREVIEW_TIMEOUT_MS = 10_000;
/** A preview model holds at most this many table rows. */
export const REPORT_PREVIEW_MAX_ROWS = 2000;
/** Previews running at once; a third gets 429. */
export const REPORT_PREVIEW_MAX_CONCURRENT = 2;
/** Previews running at once for one user; a second gets 429. */
export const REPORT_PREVIEW_MAX_PER_USER = 1;
export const REPORT_PREVIEW_RETRY_AFTER_S = 5;
/** Stale-run check: at most this often before an admission, and on this timer. */
export const REPORT_RECONCILE_MIN_GAP_MS = 60_000;
export const REPORT_RECONCILE_EVERY_MS = 10 * 60_000;

export const PREVIEW_TOO_LARGE_TEXT =
  'This report is too large to preview. Shorten the period or choose fewer sources.';
export const RUN_TOO_MANY_ROWS_TEXT =
  'This report would have more than 10 000 rows. Choose a shorter period, a coarser rollup or fewer sources.';
export const PREVIEW_BUSY_TEXT = 'Too many previews are running. Try again in a few seconds.';
export const PREVIEW_USER_BUSY_TEXT =
  'You already have a preview running. Wait for it to finish, then try again.';
export const NOT_FOUND_TEXT = 'Report run not found';
export const NOT_READY_TEXT = 'The report is not ready yet.';
export const NEEDS_USER_TEXT = 'Report runs need a signed-in user account.';

/** Runs per page of `GET /reports/runs`. */
export const REPORT_LIST_DEFAULT = 50;
export const REPORT_LIST_MAX = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The formats the server makes: every report template downloads as CSV, PDF and XLSX (B-4). */
const RENDERERS: Partial<Record<ReportFormat, ReportRenderer>> = {
  csv: csvRenderer,
  pdf: pdfRenderer,
  xlsx: xlsxRenderer,
};

export interface ReportFile {
  fileName: string;
  contentType: string;
  bytes: Buffer;
}

const requesterOf = (u: AuthUser): ReportRequester => ({
  id: u.id,
  name: u.displayName ?? u.username,
  username: u.username,
});

/** A user-facing failure becomes its HTTP error; anything else is for the exception filter (500, 503). */
function httpOf(e: ReportError): HttpException {
  if (e.status === 400) return new BadRequestException(e.message);
  if (e.status === 500) return new InternalServerErrorException(e.message);
  return new UnprocessableEntityException(e.message);
}

/**
 * Reports (B5.4e): the template list, synchronous previews, and the run lifecycle on the in-process runner.
 * A run's row, its `report_run` audit row (`outcome: "queued"`) and the cap checks happen in one admission
 * (`ReportRunner.submit`); a failed run is audited by the runner through the audit port below.
 */
@Injectable()
export class ReportsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Reports');
  private readonly registry = createReportRegistry([
    energyUsageTemplate(),
    demandMdiTemplate(),
    powerFactorTemplate(),
    dataHealthTemplate,
    alarmSummaryTemplate,
    co2Template,
  ]);
  private readonly runner: ReportRunner;
  private previewing = 0;
  /** Previews running now, per user id. */
  private readonly previewingByUser = new Map<string, number>();
  private reconcileTimer: ReturnType<typeof setInterval> | null = null;
  private lastReconcile = 0;
  /** The one restart sweep: shared by every caller, cleared only when it failed (so it is retried). */
  private sweepP: Promise<void> | null = null;
  /** Test hook: a test lowers it to force the 10 s abort quickly. */
  previewTimeoutMs = REPORT_PREVIEW_TIMEOUT_MS;

  constructor(
    private readonly runs: ReportRunRepository,
    private readonly audit: AuditService,
    /** The one `ReportDataPorts` implementation (tests pass fakes). */
    @Inject(ReportPortsService) private readonly ports: ReportDataPorts,
    @Inject(HierarchyService) private readonly hierarchy: Pick<HierarchyService, 'resolveSite'>,
  ) {
    this.runner = new ReportRunner({
      runs: this.runs,
      registry: this.registry,
      ports: this.ports,
      renderers: RENDERERS,
      audit: {
        recordRunFailed: (e) =>
          this.audit.record(null, {
            action: 'report_run',
            actor: { id: e.requester.id, username: e.requester.username ?? e.requester.name },
            targetType: 'report_run',
            targetId: e.runId,
            detail: {
              template: e.template,
              format: e.format,
              outcome: 'failed',
              error: e.error,
            },
          }),
      },
    });
  }

  /** The restart sweep runs before the first request is served (a live run would be failed otherwise). */
  async onModuleInit(): Promise<void> {
    await this.sweep().catch((e: Error) =>
      this.log.warn(`restart sweep of report runs failed: ${e.message}`),
    );
    this.reconcileTimer = setInterval(() => void this.reconcile(0), REPORT_RECONCILE_EVERY_MS);
    this.reconcileTimer.unref();
  }

  /**
   * Fails stale runs (see `ReportRunner.reconcile`), at most once per `minGapMs`. Never throws: a database that is
   * down is handled by the request that needs it.
   */
  private async reconcile(minGapMs: number): Promise<void> {
    const t = Date.now();
    if (t - this.lastReconcile < minGapMs) return;
    this.lastReconcile = t;
    try {
      await this.runner.reconcile();
    } catch (e) {
      this.log.warn(`stale report run check failed: ${(e as Error).message}`);
    }
  }

  /**
   * An unreachable database must not stop the API from starting (it answers 503 until it is back): the sweep is
   * then retried before the first run is admitted.
   *
   * ASSUMPTION: one API process per database. The sweep fails EVERY queued or running run in the database, so a
   * second instance starting against the same database would fail the first one's live runs. (Upgrades: stop the
   * old instance fully before starting the new one; see docs/runbooks/upgrading-the-software.md.)
   */
  private sweep(): Promise<void> {
    this.sweepP ??= this.runner.start().then(
      () => undefined,
      (e: unknown) => {
        this.sweepP = null;
        throw e;
      },
    );
    return this.sweepP;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    await Promise.race([this.runner.idle(), new Promise((r) => setTimeout(r, 5000).unref())]);
  }

  /** Resolves when no run is queued or running (tests). */
  idle(): Promise<void> {
    return this.runner.idle();
  }

  // ------------------------------------------------------------------------------------------ templates

  templates(retentionDays: number): ReportTemplateInfo[] {
    const formats = (Object.keys(RENDERERS) as ReportFormat[]).sort();
    return REPORT_TEMPLATE_IDS.map((id) => ({
      id,
      label: this.registry[id].label,
      description: this.registry[id].description,
      preview: REPORT_PREVIEW_TEMPLATES.includes(id),
      formats,
      retentionDays,
    }));
  }

  // ------------------------------------------------------------------------------------------ preview

  /**
   * Builds the model in this request: at most 10 s and 2000 rows, 2 previews at once. The 10 s abort cancels the
   * database statements that are in flight (`ReportPortsService` runs every call in the query scope).
   */
  async preview(user: AuthUser, body: unknown): Promise<ReportModel> {
    const parsed = ReportPreviewRequestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    if (this.previewing >= REPORT_PREVIEW_MAX_CONCURRENT)
      throw new ReportRateLimitError(PREVIEW_BUSY_TEXT, REPORT_PREVIEW_RETRY_AFTER_S);
    const mine = this.previewingByUser.get(user.id) ?? 0;
    if (mine >= REPORT_PREVIEW_MAX_PER_USER)
      throw new ReportRateLimitError(PREVIEW_USER_BUSY_TEXT, REPORT_PREVIEW_RETRY_AFTER_S);
    this.previewingByUser.set(user.id, mine + 1);
    this.previewing++;
    const ac = new AbortController();
    const timer = setTimeout(
      () => ac.abort(new ReportError(PREVIEW_TOO_LARGE_TEXT)),
      this.previewTimeoutMs,
    );
    try {
      const model = await withPeriodNote(
        await this.registry[parsed.data.template].build(
          this.ports,
          parsed.data,
          ac.signal,
          requesterOf(user),
        ),
        this.ports,
        parsed.data,
        ac.signal,
      );
      if (ac.signal.aborted || modelRowCount(model) > REPORT_PREVIEW_MAX_ROWS)
        throw new ReportError(PREVIEW_TOO_LARGE_TEXT);
      const checked = ReportModelSchema.safeParse(model);
      if (!checked.success) {
        this.log.error(`preview built an invalid model: ${checked.error.message}`);
        throw new ReportError(REPORT_GENERIC_FAILURE_TEXT, 500);
      }
      return model;
    } catch (e) {
      if (ac.signal.aborted) throw httpOf(new ReportError(PREVIEW_TOO_LARGE_TEXT));
      if (e instanceof ReportError) throw httpOf(e);
      if (e instanceof HttpException) {
        // 404/400 of an inner service: the raw text (ids, internals) is not for the user.
        this.log.warn(`preview failed: ${e.message}`);
        throw new UnprocessableEntityException(REPORT_GENERIC_FAILURE_TEXT);
      }
      throw e;
    } finally {
      clearTimeout(timer);
      this.previewing--;
      const left = (this.previewingByUser.get(user.id) ?? 1) - 1;
      if (left <= 0) this.previewingByUser.delete(user.id);
      else this.previewingByUser.set(user.id, left);
    }
  }

  // ------------------------------------------------------------------------------------------ runs

  /** Queues a run; answers with the stored (queued) run. */
  async submit(user: AuthUser, body: unknown, req: AuthedRequest | null): Promise<ReportRunDto> {
    const parsed = ReportRunRequestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(formatIssues(parsed.error));
    const { params, format } = parsed.data;
    if (!RENDERERS[format]) throw new UnprocessableEntityException(FORMAT_UNAVAILABLE_TEXT);
    if (!UUID.test(user.id)) throw new ForbiddenException(NEEDS_USER_TEXT);
    const now = Date.now();
    const cut = await this.ports.productionCut?.(params.siteId, new AbortController().signal);
    if (estimateReportRows(params, { now, cut }) > REPORT_MAX_RUN_ROWS)
      throw new UnprocessableEntityException(RUN_TOO_MANY_ROWS_TEXT);
    // The 2 000-row PDF cap (answer 17) is checked on the built model only: the estimate counts buckets x sources,
    // but most templates build one row per bucket, so an estimate would refuse reports that fit.
    await this.sweep(); // single-flight: never a second sweep after a successful one
    await this.reconcile(REPORT_RECONCILE_MIN_GAP_MS); // frees runs a database blip left queued or running
    const siteId = await this.hierarchy.resolveSite(params.siteId);
    const requester = requesterOf(user);
    const id = await this.runner.submit({ requester, params, format }, async () => {
      const runId = randomUUID();
      await this.runs.create({
        id: runId,
        siteId,
        template: params.template,
        format,
        params: JSON.stringify(params),
        requestedBy: user.id,
        requestedAt: new Date(),
      });
      await this.audit.record(req, {
        action: 'report_run',
        actor: { id: user.id, username: user.username },
        targetType: 'report_run',
        targetId: runId,
        detail: {
          template: params.template,
          format,
          period: params.period,
          ...(params.period === 'custom' ? { from: params.from, to: params.to } : {}),
          sourceCount: params.sources.length,
          outcome: 'queued',
        },
      });
      return runId;
    });
    const rec = await this.runs.get(id);
    if (!rec) throw new InternalServerErrorException();
    return this.toDto(rec);
  }

  /** Own runs; with `reports.read.all` every run. Newest first; `before` is the id of the last run of the previous page. */
  async list(user: AuthUser, q: { limit: number; before?: string }): Promise<ReportRunDto[]> {
    const all = this.canReadAll(user.role);
    let before: { requestedAt: Date; id: string } | undefined;
    if (q.before !== undefined) {
      const rec = UUID.test(q.before) ? await this.runs.get(q.before) : null;
      if (!rec || !this.canSee(user, rec)) return [];
      before = { requestedAt: rec.requestedAt, id: rec.id };
    }
    const page = { limit: q.limit, offset: 0, ...(before ? { before } : {}) };
    const rows = all ? await this.runs.listAll(page) : await this.runs.listOwn(user.id, page);
    return rows.map((r) => this.toDto(r));
  }

  /** The ownership check comes first: another user's run, in any status, is a 404 like an unknown id. */
  async get(user: AuthUser, id: string): Promise<ReportRunDto> {
    return this.toDto(await this.visibleRun(user, id));
  }

  async file(user: AuthUser, id: string): Promise<ReportFile> {
    const rec = await this.visibleRun(user, id); // 404 before 409
    if (rec.status === 'queued' || rec.status === 'running')
      throw new ConflictException(NOT_READY_TEXT);
    if (rec.status !== 'done') throw new NotFoundException(NOT_FOUND_TEXT);
    const f = await this.runs.getFile(id);
    if (!f || !REPORT_FILE_NAME.test(f.fileName)) throw new NotFoundException(NOT_FOUND_TEXT);
    return { fileName: f.fileName, contentType: REPORT_CONTENT_TYPES[rec.format], bytes: f.bytes };
  }

  // ------------------------------------------------------------------------------------------ helpers

  private canReadAll(role: Role): boolean {
    return hasPermission(role, 'reports.read.all');
  }

  private canSee(user: AuthUser, rec: ReportRunRecord): boolean {
    return rec.requestedBy === user.id || this.canReadAll(user.role);
  }

  private async visibleRun(user: AuthUser, id: string): Promise<ReportRunRecord> {
    const rec = UUID.test(id) ? await this.runs.get(id) : null;
    if (!rec || !this.canSee(user, rec)) throw new NotFoundException(NOT_FOUND_TEXT);
    return rec;
  }

  private toDto(r: ReportRunRecord): ReportRunDto {
    let params: ReportParams;
    try {
      params = ReportParamsSchema.parse(JSON.parse(r.params));
    } catch {
      this.log.warn(`report run ${r.id} has unreadable params`);
      // no period is claimed: a custom period without dates is the "unknown period" placeholder. It is built
      // without the custom-range refine (which would reject it, and one bad row must not fail the whole list).
      params = ReportParamsBaseSchema.parse({ template: r.template, period: 'custom' });
    }
    return {
      id: r.id,
      siteId: r.siteId,
      template: r.template,
      params,
      format: r.format,
      status: r.status,
      error: r.error,
      requestedBy: r.requestedBy,
      requestedByName: r.requestedByName,
      requestedAt: r.requestedAt.toISOString(),
      startedAt: r.startedAt ? r.startedAt.toISOString() : null,
      finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
      fileName: r.fileName,
      fileSize: r.fileSize,
    };
  }
}
