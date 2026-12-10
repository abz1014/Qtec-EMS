import sql from 'mssql';
import { MssqlAppDb, nv, type MssqlParam, type TypedParam } from './mssql-app-db';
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

/** A Buffer sent as varbinary(max); an untyped Buffer would be guessed from its size. */
const bin = (value: Buffer): TypedParam => ({ type: () => sql.VarBinary(sql.MAX), value });

/** Every column except file_bytes, plus the requester's display name. */
const RUN_COLS = `r.id, r.site_id, r.template, r.format, r.status, r.params, r.error, r.requested_by,
  u.display_name AS requested_by_name, r.requested_at, r.started_at, r.finished_at, r.file_name, r.file_size`;
const RUN_FROM = 'FROM app.report_run r LEFT JOIN app.app_user u ON u.id = r.requested_by';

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

/** ` AND (requested_at, id) below the cursor` for a keyset page; pushes its two parameters. */
function beforeSql(page: ReportPage, params: MssqlParam[]): string {
  if (!page.before) return '';
  params.push(page.before.requestedAt, page.before.id);
  const at = `@p${params.length - 1}`;
  const id = `@p${params.length}`;
  return ` AND (r.requested_at < ${at} OR (r.requested_at = ${at} AND r.id < ${id}))`;
}

/** SQL Server report runs. Same shape as the PostgreSQL repository. */
export class MssqlReportRunRepository extends ReportRunRepository {
  constructor(private readonly db: MssqlAppDb) {
    super();
  }

  async create(run: NewReportRun): Promise<void> {
    await this.db.execute(
      `INSERT INTO app.report_run (id, site_id, template, format, status, params, requested_by, requested_at)
       VALUES (@p1, @p2, @p3, @p4, 'queued', @p5, @p6, @p7)`,
      [
        run.id,
        run.siteId,
        run.template,
        run.format,
        nv(run.params),
        run.requestedBy,
        run.requestedAt,
      ],
    );
  }

  async markRunning(id: string, at: Date): Promise<void> {
    await this.db.execute(
      "UPDATE app.report_run SET status = 'running', started_at = @p2 WHERE id = @p1 AND status = 'queued'",
      [id, at],
    );
  }

  async markDone(id: string, file: ReportFileInput, at: Date): Promise<void> {
    assertFileSize(file.bytes);
    await this.db.execute(
      `UPDATE app.report_run SET status = 'done', error = NULL, finished_at = @p2, file_name = @p3,
              file_size = @p4, file_bytes = @p5
        WHERE id = @p1 AND status IN ('queued', 'running')`,
      [id, at, nv(file.fileName), file.bytes.length, bin(file.bytes)],
    );
  }

  async markFailed(id: string, error: string, at: Date): Promise<void> {
    await this.db.execute(
      `UPDATE app.report_run SET status = 'failed', error = @p2, finished_at = @p3
        WHERE id = @p1 AND status IN ('queued', 'running')`,
      [id, nv(error.slice(0, REPORT_ERROR_MAX_CHARS)), at],
    );
  }

  async get(id: string): Promise<ReportRunRecord | null> {
    const rows = await this.db.query<RunRow>(`SELECT ${RUN_COLS} ${RUN_FROM} WHERE r.id = @p1`, [
      id,
    ]);
    return rows[0] ? toRecord(rows[0]) : null;
  }

  async listOwn(userId: string, page: ReportPage): Promise<ReportRunRecord[]> {
    assertPage(page);
    const params: MssqlParam[] = [userId, page.limit, page.offset];
    const before = beforeSql(page, params);
    const rows = await this.db.query<RunRow>(
      `SELECT ${RUN_COLS} ${RUN_FROM} WHERE r.requested_by = @p1${before}
        ORDER BY r.requested_at DESC, r.id DESC OFFSET @p3 ROWS FETCH NEXT @p2 ROWS ONLY`,
      params,
    );
    return rows.map(toRecord);
  }

  async listAll(page: ReportPage): Promise<ReportRunRecord[]> {
    assertPage(page);
    const params: MssqlParam[] = [page.limit, page.offset];
    const before = beforeSql(page, params);
    const rows = await this.db.query<RunRow>(
      `SELECT ${RUN_COLS} ${RUN_FROM} WHERE 1 = 1${before}
        ORDER BY r.requested_at DESC, r.id DESC OFFSET @p2 ROWS FETCH NEXT @p1 ROWS ONLY`,
      params,
    );
    return rows.map(toRecord);
  }

  async getFile(id: string): Promise<{ fileName: string; bytes: Buffer } | null> {
    const rows = await this.db.query<{ file_name: string; file_bytes: Buffer }>(
      `SELECT file_name, file_bytes FROM app.report_run
        WHERE id = @p1 AND status = 'done' AND file_bytes IS NOT NULL`,
      [id],
    );
    return rows[0] ? { fileName: rows[0].file_name, bytes: rows[0].file_bytes } : null;
  }

  async countToday(userId: string, dayStart: Date): Promise<number> {
    const rows = await this.db.query<{ n: number }>(
      'SELECT count(*) AS n FROM app.report_run WHERE requested_by = @p1 AND requested_at >= @p2',
      [userId, dayStart],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async sweepInterrupted(error: string, at: Date): Promise<number> {
    return this.db.execute(
      `UPDATE app.report_run SET status = 'failed', error = @p1, finished_at = @p2
        WHERE status IN ('queued', 'running')`,
      [nv(error.slice(0, REPORT_ERROR_MAX_CHARS)), at],
    );
  }

  async listUnfinishedBefore(cutoff: Date, limit: number): Promise<ReportRunRecord[]> {
    assertPage({ limit, offset: 0 });
    const rows = await this.db.query<RunRow>(
      `SELECT TOP (@p2) ${RUN_COLS} ${RUN_FROM}
        WHERE r.status IN ('queued', 'running') AND r.requested_at < @p1
        ORDER BY r.requested_at, r.id`,
      [cutoff, limit],
    );
    return rows.map(toRecord);
  }

  async purge(cutoff: Date, batch: number): Promise<number> {
    assertPurgeBatch(batch);
    return this.db.execute(
      `DELETE FROM app.report_run WHERE id IN
         (SELECT TOP (@p2) id FROM app.report_run WHERE requested_at < @p1
            AND status NOT IN ('queued', 'running') ORDER BY requested_at, id)`,
      [cutoff, batch],
    );
  }
}
