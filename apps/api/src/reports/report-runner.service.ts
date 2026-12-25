import { Logger } from '@nestjs/common';
import {
  REPORT_MAX_FILE_BYTES,
  ReportModelSchema,
  REPORT_MAX_RUN_ROWS,
  startOfSiteDay,
  type ReportFormat,
  type ReportParams,
} from '@qtech-ems/contracts';
import { reportFileName, reportPeriodStart } from './report-files';
import { withPeriodNote } from './templates/report-scope';
import {
  FORMAT_UNAVAILABLE_TEXT,
  RESTART_TEXT,
  PDF_ROW_CAP_TEXT,
  REPORT_PDF_MAX_ROWS,
  ROW_CAP_TEXT,
  SIZE_CAP_TEXT,
  ReportError,
  ReportRateLimitError,
  modelRowCount,
  throwIfAborted,
  yieldToEventLoop,
  type ReportPorts,
  type ReportRenderer,
  type ReportRequester,
} from './report.model';
import { csvRenderer } from './render/csv';
import type { ReportRegistry } from './templates/registry';

export const REPORT_RUN_TIMEOUT_MS = 60_000;
/** Stored on a run that the database says is unfinished but this process is not working on. */
export const STALE_RUN_TEXT = 'The report was lost after a database problem. Run it again.';
/** Queued plus running runs, in all. */
export const REPORT_MAX_PENDING = 20;
/** Queued plus running runs of one user. */
export const REPORT_MAX_PENDING_PER_USER = 3;
/** Runs one user may ask for in a PKT day. */
export const REPORT_MAX_PER_USER_PER_DAY = 20;
const DAY_MS = 24 * 3_600_000;
const MAX_ERROR_CHARS = 500;

export const REPORT_TIMEOUT_TEXT = 'The report took longer than 60 seconds and was stopped.';
/** Stored for any failure that is not a `ReportError`: raw messages (hosts, table names) never reach a user. */
export const REPORT_GENERIC_FAILURE_TEXT =
  'The report failed. Try again or contact the administrator.';
export const REPORT_INVALID_MODEL_TEXT =
  'The report could not be built because its data was not valid. Contact the administrator.';

export interface ReportFileResult {
  fileName: string;
  fileSize: number;
  bytes: Buffer;
}

/**
 * The run table, as the runner needs it. B5.2's repository implements it (it also creates and reads runs, which
 * the module does). `countToday` counts the user's runs with `requested_at >= dayStart`.
 */
export interface ReportRunsPort {
  markRunning(id: string, at: Date): Promise<void>;
  markDone(id: string, file: ReportFileResult, at: Date): Promise<void>;
  markFailed(id: string, error: string, at: Date): Promise<void>;
  countToday(userId: string, dayStart: Date): Promise<number>;
  /** Queued and running runs become failed with `error`; returns how many. */
  sweepInterrupted(error: string, at: Date): Promise<number>;
  /** Queued or running runs requested before `cutoff` (oldest first, at most `limit`). */
  listUnfinishedBefore(cutoff: Date, limit: number): Promise<{ id: string }[]>;
}

/** Writes the `report_run` audit row with `outcome: "failed"` as the requester (B5.4e wires the audit service). */
export interface ReportAuditPort {
  recordRunFailed(e: {
    runId: string;
    requester: ReportRequester;
    template: ReportParams['template'];
    format: ReportFormat;
    error: string;
  }): Promise<void>;
}

export interface ReportRunnerDeps {
  runs: ReportRunsPort;
  audit: ReportAuditPort;
  registry: ReportRegistry;
  ports: ReportPorts;
  /** Renderers by format; csv by default (the report service passes csv, pdf and xlsx). A missing format fails the run. */
  renderers?: Partial<Record<ReportFormat, ReportRenderer>>;
  timeoutMs?: number;
  /** Test hook; defaults to `setImmediate`. */
  yieldToLoop?: () => Promise<void>;
}

export interface ReportJobInput {
  requester: ReportRequester;
  params: ReportParams;
  format: ReportFormat;
}

interface Job extends ReportJobInput {
  id: string;
}

/**
 * Runs report jobs in this process: a FIFO, one at a time, 60 s each. Not registered in a module (B5.4e does).
 *
 * Caps (all raise `ReportRateLimitError`, which the module answers as 429 with Retry-After): 20 pending runs
 * in all and 3 per user (queued plus running), and 20 runs per user per PKT day.
 */
export class ReportRunner {
  private readonly log = new Logger('ReportRunner');
  private readonly queue: Job[] = [];
  private readonly renderers: Partial<Record<ReportFormat, ReportRenderer>>;
  private readonly timeoutMs: number;
  private readonly yieldToLoop: () => Promise<void>;
  /** Queued, running and being-created runs, per user. */
  private readonly pendingByUser = new Map<string, number>();
  /** Per-user admission chain: one admission (count + create) at a time per user. */
  private readonly admission = new Map<string, Promise<unknown>>();
  /** Ids of the runs this runner holds (being created, queued or running); the reconcile never touches them. */
  private readonly live = new Set<string>();
  private pending = 0;
  private busy = false;
  private idleWaiters: (() => void)[] = [];

  constructor(private readonly deps: ReportRunnerDeps) {
    this.renderers = deps.renderers ?? { csv: csvRenderer };
    this.timeoutMs = deps.timeoutMs ?? REPORT_RUN_TIMEOUT_MS;
    this.yieldToLoop = deps.yieldToLoop ?? yieldToEventLoop;
  }

  private now(): number {
    return this.deps.ports.now();
  }

  /**
   * Startup sweep: a run left queued or running by a dead process becomes failed. It must run before the first
   * `submit` (B5.4e calls it in `onModuleInit`, before routes serve), or it would fail runs that are live.
   */
  async start(): Promise<number> {
    const n = await this.deps.runs.sweepInterrupted(RESTART_TEXT, new Date(this.now()));
    if (n > 0) this.log.warn(`${n} report run(s) were interrupted by a restart`);
    return n;
  }

  /**
   * Fails runs the database shows as queued or running that this runner is not working on and that are older than
   * the longest a live run can take (its own timeout, the settle wait after it, and a full queue ahead of it). Such
   * a run is left over when the database failed while it was being marked done and then failed too; without this it
   * stays "running" (a download answers 409 for ever and it counts towards the user's pending cap) until a restart.
   * Returns how many were failed.
   */
  async reconcile(): Promise<number> {
    const at = this.now();
    const cutoff = new Date(at - (2 + REPORT_MAX_PENDING) * this.timeoutMs);
    const rows = await this.deps.runs.listUnfinishedBefore(cutoff, 200);
    let n = 0;
    for (const r of rows) {
      if (this.live.has(r.id)) continue;
      try {
        await this.deps.runs.markFailed(r.id, STALE_RUN_TEXT, new Date(this.now()));
        n++;
      } catch (e) {
        this.log.error(`could not fail stale report run ${r.id}: ${(e as Error).message}`);
      }
    }
    if (n > 0) this.log.warn(`${n} stale report run(s) were marked failed`);
    return n;
  }

  /**
   * Admits a run: checks the caps, calls `createRun` (the module inserts the `queued` row and returns its id),
   * and queues it. Throws `ReportRateLimitError` when a cap is hit, before any row is created. Admissions of
   * one user are serialised, so parallel requests cannot all pass the daily count.
   */
  submit(input: ReportJobInput, createRun: () => Promise<string>): Promise<string> {
    const user = input.requester.id;
    const prev = this.admission.get(user) ?? Promise.resolve();
    const mine = prev.then(
      () => this.admit(input, createRun),
      () => this.admit(input, createRun),
    );
    const tail = mine.catch(() => undefined);
    this.admission.set(user, tail);
    void tail.then(() => {
      if (this.admission.get(user) === tail) this.admission.delete(user);
    });
    return mine;
  }

  private async admit(input: ReportJobInput, createRun: () => Promise<string>): Promise<string> {
    const user = input.requester.id;
    if (this.pending >= REPORT_MAX_PENDING)
      throw new ReportRateLimitError('Too many reports are waiting. Try again in a minute.', 60);
    if ((this.pendingByUser.get(user) ?? 0) >= REPORT_MAX_PENDING_PER_USER)
      throw new ReportRateLimitError(
        'You already have 3 reports waiting. Wait for one to finish.',
        30,
      );
    // Reserve the slot before the awaits below (other users admit at the same time).
    this.hold(user, 1);
    try {
      const now = this.now();
      const dayStart = startOfSiteDay(now);
      const today = await this.deps.runs.countToday(user, new Date(dayStart));
      if (today >= REPORT_MAX_PER_USER_PER_DAY)
        throw new ReportRateLimitError(
          `You can ask for ${REPORT_MAX_PER_USER_PER_DAY} reports a day. Try again tomorrow.`,
          Math.max(1, Math.ceil((dayStart + DAY_MS - now) / 1000)),
        );
      const id = await createRun();
      this.live.add(id);
      this.queue.push({ ...input, id });
      this.pump();
      return id;
    } catch (e) {
      this.hold(user, -1);
      throw e;
    }
  }

  /** Resolves when nothing is queued or running (tests, shutdown). */
  idle(): Promise<void> {
    if (!this.busy && this.queue.length === 0) return Promise.resolve();
    return new Promise((r) => this.idleWaiters.push(r));
  }

  private hold(user: string, delta: number): void {
    this.pending += delta;
    const n = (this.pendingByUser.get(user) ?? 0) + delta;
    if (n <= 0) this.pendingByUser.delete(user);
    else this.pendingByUser.set(user, n);
  }

  private pump(): void {
    if (this.busy) return;
    const job = this.queue.shift();
    if (!job) {
      const w = this.idleWaiters;
      this.idleWaiters = [];
      for (const r of w) r();
      return;
    }
    this.busy = true;
    void this.run(job).finally(() => {
      this.live.delete(job.id);
      this.hold(job.requester.id, -1);
      this.busy = false;
      this.pump();
    });
  }

  private async run(job: Job): Promise<void> {
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        const e = new ReportError(REPORT_TIMEOUT_TEXT, 500);
        ac.abort(e);
        reject(e);
      }, this.timeoutMs);
    });
    timeout.catch(() => undefined); // a run that ends first must not leave an unhandled rejection
    let work: Promise<ReportFileResult> | undefined;
    try {
      await this.deps.runs.markRunning(job.id, new Date(this.now()));
      work = this.produce(job, ac.signal);
      const file = await Promise.race([work, timeout]);
      await this.deps.runs.markDone(job.id, file, new Date(this.now()));
    } catch (e) {
      await this.fail(job, e);
    } finally {
      clearTimeout(timer);
    }
    if (timedOut && work) await this.settleAfterTimeout(job, work);
  }

  /**
   * A template that ignores `signal` may still be working after the timeout. Keep the queue busy until it
   * settles, at most one more timeout, so it never runs beside the next job.
   */
  private async settleAfterTimeout(job: Job, work: Promise<unknown>): Promise<void> {
    let hard: ReturnType<typeof setTimeout> | undefined;
    const gaveUp = new Promise<boolean>((r) => {
      hard = setTimeout(() => r(true), this.timeoutMs);
    });
    const settled = work.then(
      () => false,
      () => false,
    );
    if (await Promise.race([settled, gaveUp]))
      this.log.error(
        `report run ${job.id} ignored its abort signal and is still running ${this.timeoutMs * 2} ms after it started; moving on`,
      );
    clearTimeout(hard);
  }

  private async produce(job: Job, signal: AbortSignal): Promise<ReportFileResult> {
    const { params, format, requester } = job;
    const renderer = this.renderers[format];
    if (!renderer) throw new ReportError(FORMAT_UNAVAILABLE_TEXT);
    const template = this.deps.registry[params.template];
    const model = await withPeriodNote(
      await template.build(this.deps.ports, params, signal, requester),
      this.deps.ports,
      params,
      signal,
    );
    throwIfAborted(signal);
    if (modelRowCount(model) > REPORT_MAX_RUN_ROWS) throw new ReportError(ROW_CAP_TEXT);
    if (format === 'pdf' && modelRowCount(model) > REPORT_PDF_MAX_ROWS)
      throw new ReportError(PDF_ROW_CAP_TEXT);
    const checked = ReportModelSchema.safeParse(model);
    if (!checked.success) {
      this.log.error(`report run ${job.id} built an invalid model: ${checked.error.message}`);
      throw new ReportError(REPORT_INVALID_MODEL_TEXT, 500);
    }
    await this.yieldToLoop(); // between the build step and the render step
    throwIfAborted(signal);
    const bytes = await renderer.render(model, { signal, yieldToLoop: this.yieldToLoop });
    throwIfAborted(signal);
    if (bytes.length > REPORT_MAX_FILE_BYTES) throw new ReportError(SIZE_CAP_TEXT);
    // a preset period is named by the production day it starts on (F-1c); a custom range by its own start
    const cut = await this.deps.ports.productionCut?.(params.siteId, signal);
    return {
      fileName: reportFileName(params.template, reportPeriodStart(params, this.now(), cut), format),
      fileSize: bytes.length,
      bytes,
    };
  }

  private async fail(job: Job, e: unknown): Promise<void> {
    const raw = e instanceof Error ? e.message : String(e);
    // Only a ReportError carries text meant for users; anything else (DB errors, TypeErrors) stays in the log.
    const error =
      e instanceof ReportError
        ? (raw || REPORT_GENERIC_FAILURE_TEXT).slice(0, MAX_ERROR_CHARS)
        : REPORT_GENERIC_FAILURE_TEXT;
    if (!(e instanceof ReportError)) this.log.error(`report run ${job.id} failed: ${raw}`);
    // Audit first: a client that sees the run as failed must also find its failed audit row.
    try {
      await this.deps.audit.recordRunFailed({
        runId: job.id,
        requester: job.requester,
        template: job.params.template,
        format: job.format,
        error,
      });
    } catch (err) {
      this.log.warn(`report run ${job.id}: audit write failed: ${(err as Error).message}`);
    }
    try {
      await this.deps.runs.markFailed(job.id, error, new Date(this.now()));
    } catch (err) {
      this.log.error(`could not mark report run ${job.id} failed: ${(err as Error).message}`);
    }
  }
}
