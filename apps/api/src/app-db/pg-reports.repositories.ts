import { Logger } from '@nestjs/common';
import { AppDbService } from './app-db.service';
import {
  REPORT_ERROR_MAX_CHARS,
  ReportRunRepository,
  assertFileSize,
  assertPage,
  assertPurgeBatch,
  type NewReportRun,
  type ReportFileInput,
  type ReportPage,
  type ReportRunRecord,
} from './reports.repositories';

interface RunRow {
  id: string;
  site_id: string;
  template: ReportRunRecord['template'];
  format: ReportRunRecord['format'];
  status: ReportRunRecord['status'];
  params: string;
  error: string | null;
  requested_by: string;
  requested_by_name: string | null;
  requested_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  file_name: string | null;
  file_size: number | null;
}

/**
 * Report runs deleted by one statement of the clean-up. A file is up to 20 MiB and one statement must end within the
 * server's limit of 10 s: 50 files in one took 20 s on the test machine; 5 take up to about a third of that limit.
 */
const PURGE_STEP = 5;

/** Every column except file_bytes, plus the requester's display name. */
const RUN_COLS = `r.id, r.site_id, r.template, r.format, r.status, r.params, r.error, r.requested_by,
  u.display_name AS requested_by_name, r.requested_at, r.started_at, r.finished_at, r.file_name, r.file_size`;
const RUN_FROM = 'FROM report_run r LEFT JOIN app_user u ON u.id = r.requested_by';

const toRecord = (r: RunRow): ReportRunRecord => ({
  id: r.id,
  siteId: r.site_id,
  template: r.template,
  format: r.format,
  status: r.status,
  params: r.params,
  error: r.error,
  requestedBy: r.requested_by,
  requestedByName: r.requested_by_name,
  requestedAt: r.requested_at,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  fileName: r.file_name,
  fileSize: r.file_size,
});

/** ` AND (requested_at, id) < (...)` for a keyset page; pushes its two parameters. */
function beforeSql(page: ReportPage, params: unknown[]): string {
  if (!page.before) return '';
  params.push(page.before.requestedAt, page.before.id);
  return ` AND (r.requested_at, r.id) < ($${params.length - 1}, $${params.length})`;
}

/** PostgreSQL report runs. */
export class PgReportRunRepository extends ReportRunRepository {
  private readonly logger = new Logger(PgReportRunRepository.name);

  constructor(private readonly db: AppDbService) {
    super();
  }

  async create(run: NewReportRun): Promise<void> {
    await this.db.execute(
      `INSERT INTO report_run (id, site_id, template, format, status, params, requested_by, requested_at)
       VALUES ($1, $2, $3, $4, 'queued', $5, $6, $7)`,
      [run.id, run.siteId, run.template, run.format, run.params, run.requestedBy, run.requestedAt],
    );
  }

  async markRunning(id: string, at: Date): Promise<void> {
    await this.db.execute(
      "UPDATE report_run SET status = 'running', started_at = $2 WHERE id = $1 AND status = 'queued'",
      [id, at],
    );
  }

  async markDone(id: string, file: ReportFileInput, at: Date): Promise<void> {
    assertFileSize(file.bytes);
    await this.db.execute(
      `UPDATE report_run SET status = 'done', error = NULL, finished_at = $2, file_name = $3, file_size = $4,
              file_bytes = $5
        WHERE id = $1 AND status IN ('queued', 'running')`,
      [id, at, file.fileName, file.bytes.length, file.bytes],
    );
  }

  async markFailed(id: string, error: string, at: Date): Promise<void> {
    await this.db.execute(
      `UPDATE report_run SET status = 'failed', error = $2, finished_at = $3
        WHERE id = $1 AND status IN ('queued', 'running')`,
      [id, error.slice(0, REPORT_ERROR_MAX_CHARS), at],
    );
  }

  async get(id: string): Promise<ReportRunRecord | null> {
    const rows = await this.db.query<RunRow>(`SELECT ${RUN_COLS} ${RUN_FROM} WHERE r.id = $1`, [
      id,
    ]);
    return rows[0] ? toRecord(rows[0]) : null;
  }

  async listOwn(userId: string, page: ReportPage): Promise<ReportRunRecord[]> {
    assertPage(page);
    const params: unknown[] = [userId];
    const before = beforeSql(page, params);
    params.push(page.limit, page.offset);
    const rows = await this.db.query<RunRow>(
      `SELECT ${RUN_COLS} ${RUN_FROM} WHERE r.requested_by = $1${before}
        ORDER BY r.requested_at DESC, r.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return rows.map(toRecord);
  }

  async listAll(page: ReportPage): Promise<ReportRunRecord[]> {
    assertPage(page);
    const params: unknown[] = [];
    const before = beforeSql(page, params);
    params.push(page.limit, page.offset);
    const rows = await this.db.query<RunRow>(
      `SELECT ${RUN_COLS} ${RUN_FROM} WHERE TRUE${before}
        ORDER BY r.requested_at DESC, r.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return rows.map(toRecord);
  }

  async getFile(id: string): Promise<{ fileName: string; bytes: Buffer } | null> {
    const rows = await this.db.query<{ file_name: string; file_bytes: Buffer }>(
      `SELECT file_name, file_bytes FROM report_run
        WHERE id = $1 AND status = 'done' AND file_bytes IS NOT NULL`,
      [id],
    );
    return rows[0] ? { fileName: rows[0].file_name, bytes: rows[0].file_bytes } : null;
  }

  async countToday(userId: string, dayStart: Date): Promise<number> {
    const rows = await this.db.query<{ n: string }>(
      'SELECT count(*) AS n FROM report_run WHERE requested_by = $1 AND requested_at >= $2',
      [userId, dayStart],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async sweepInterrupted(error: string, at: Date): Promise<number> {
    return this.db.execute(
      `UPDATE report_run SET status = 'failed', error = $1, finished_at = $2
        WHERE status IN ('queued', 'running')`,
      [error.slice(0, REPORT_ERROR_MAX_CHARS), at],
    );
  }

  async listUnfinishedBefore(cutoff: Date, limit: number): Promise<ReportRunRecord[]> {
    assertPage({ limit, offset: 0 });
    const rows = await this.db.query<RunRow>(
      `SELECT ${RUN_COLS} ${RUN_FROM} WHERE r.status IN ('queued', 'running') AND r.requested_at < $1
        ORDER BY r.requested_at, r.id LIMIT $2`,
      [cutoff, limit],
    );
    return rows.map(toRecord);
  }

  async purge(cutoff: Date, batch: number): Promise<number> {
    assertPurgeBatch(batch);
    let gone = 0;
    let step = PURGE_STEP;
    while (gone < batch) {
      const want = Math.min(step, batch - gone);
      let n: number;
      try {
        n = await this.db.execute(
          `DELETE FROM report_run WHERE id IN
             (SELECT id FROM report_run WHERE requested_at < $1
                AND status NOT IN ('queued', 'running') ORDER BY requested_at, id LIMIT $2)`,
          [cutoff, want],
        );
      } catch (err) {
        if (want > 1) {
          step = 1; // a slow disk may still manage one file at a time
          this.logger.warn(`report clean-up goes on one file at a time: ${(err as Error).message}`);
          continue;
        }
        // what is gone stays gone and is reported; the next night goes on, and fails here if it still cannot
        if (gone > 0) {
          this.logger.warn(
            `report clean-up stopped after ${gone} files of this batch: ${(err as Error).message}`,
          );
          return gone;
        }
        throw err;
      }
      gone += n;
      if (n < want) break;
    }
    return gone;
  }
}
