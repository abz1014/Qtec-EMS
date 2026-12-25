/** Server-made report runs (B5.2, migration 0015). Raw storage only; the lifecycle rules live in the reports module. */
import { REPORT_MAX_FILE_BYTES } from '@qtech-ems/contracts';
import type { ReportFormat, ReportRunStatus, ReportTemplateId } from '@qtech-ems/contracts';

/**
 * Rows one call of `purge` may delete. A row holds up to 20 MiB, so one MSSQL delete of 5000 rows would blow up the
 * transaction log; the alarm purge batch (PURGE_BATCH_SIZE, 5000) is not used here. SQL Server deletes them in one
 * statement; PostgreSQL in steps of 5.
 */
export const REPORT_PURGE_BATCH_SIZE = 50;

/** A run as stored. `params` is the request as JSON text (SQL never reads inside it); no file bytes. */
export interface ReportRunRecord {
  id: string;
  siteId: string;
  template: ReportTemplateId;
  format: ReportFormat;
  status: ReportRunStatus;
  params: string;
  error: string | null;
  requestedBy: string;
  /** `app_user.display_name`, joined on read; null if the join finds no user. */
  requestedByName: string | null;
  requestedAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  fileName: string | null;
  fileSize: number | null;
}

export interface NewReportRun {
  id: string;
  siteId: string;
  template: ReportTemplateId;
  format: ReportFormat;
  params: string;
  requestedBy: string;
  requestedAt: Date;
}

/** Same shape as the runner's `ReportFileResult`. `fileSize` is ignored: the stored size is `bytes.length`. */
export interface ReportFileInput {
  fileName: string;
  fileSize: number;
  bytes: Buffer;
}

export interface ReportPage {
  limit: number;
  offset: number;
  /** Keyset: only runs older than this one (`requested_at`, then `id`, newest first). With `before`, `offset` is 0. */
  before?: { requestedAt: Date; id: string };
}

export abstract class ReportRunRepository {
  /** Inserts a queued run. */
  abstract create(run: NewReportRun): Promise<void>;
  /** queued -> running; any other status is left alone. */
  abstract markRunning(id: string, at: Date): Promise<void>;
  /**
   * queued or running -> done, with the file. Throws (and stores nothing) if `bytes` is larger than
   * REPORT_MAX_FILE_BYTES.
   */
  abstract markDone(id: string, file: ReportFileInput, at: Date): Promise<void>;
  /** queued or running -> failed; the error is cut to 500 characters. */
  abstract markFailed(id: string, error: string, at: Date): Promise<void>;
  abstract get(id: string): Promise<ReportRunRecord | null>;
  /** One user's runs, newest first. Never selects the file bytes. */
  abstract listOwn(userId: string, page: ReportPage): Promise<ReportRunRecord[]>;
  /** Every run, newest first. Never selects the file bytes. */
  abstract listAll(page: ReportPage): Promise<ReportRunRecord[]>;
  /** The stored file of a done run, or null when the run has none. */
  abstract getFile(id: string): Promise<{ fileName: string; bytes: Buffer } | null>;
  /** The user's runs with `requested_at >= dayStart` (the caller passes the PKT midnight). */
  abstract countToday(userId: string, dayStart: Date): Promise<number>;
  /** Queued and running runs become failed with `error`; returns how many. */
  abstract sweepInterrupted(error: string, at: Date): Promise<number>;
  /** Queued or running runs requested before `cutoff`, oldest first, at most `limit` (1 to 200). Never selects the file bytes. */
  abstract listUnfinishedBefore(cutoff: Date, limit: number): Promise<ReportRunRecord[]>;
  /** Deletes up to `batch` (1 to REPORT_PURGE_BATCH_SIZE) finished runs requested before `cutoff` (never queued or running ones); returns how many went. */
  abstract purge(cutoff: Date, batch: number): Promise<number>;
}

export const REPORT_ERROR_MAX_CHARS = 500;

export function assertPurgeBatch(batch: number): void {
  if (!Number.isInteger(batch) || batch < 1 || batch > REPORT_PURGE_BATCH_SIZE)
    throw new RangeError(`purge batch must be 1 to ${REPORT_PURGE_BATCH_SIZE}, got ${batch}`);
}

export function assertFileSize(bytes: Buffer): void {
  if (bytes.length > REPORT_MAX_FILE_BYTES)
    throw new RangeError(`report file is larger than ${REPORT_MAX_FILE_BYTES} bytes`);
}

export function assertPage(page: ReportPage): void {
  if (
    !Number.isInteger(page.limit) ||
    !Number.isInteger(page.offset) ||
    page.limit < 1 ||
    page.limit > 200 ||
    page.offset < 0
  )
    throw new RangeError('page needs limit 1 to 200 and offset 0 or more');
}
