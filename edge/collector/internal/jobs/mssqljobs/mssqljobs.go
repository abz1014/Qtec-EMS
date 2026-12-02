// Package mssqljobs implements the SQL Server side of the job scheduler: the application lock,
// the ops.job_run recorder and the maintenance jobs that call the ops.* procs of migration 0007.
package mssqljobs

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"fmt"
	"log/slog"
	"time"
)

// LockPrefix is prepended to the job name to form the sp_getapplock resource.
const LockPrefix = "ems_job:"

// Locker takes a session-level exclusive application lock on a dedicated connection.
//
// Session ownership (not Transaction) is deliberate: a job runs many short autocommit batches
// (retention deletes 4000 rows per transaction), so no single transaction spans the run. The lock is
// held by the connection until released, and SQL Server drops it when the connection or the process
// dies, so a crashed runner never leaves a stuck lock.
type Locker struct{ DB *sql.DB }

// TryLock does not wait (@LockTimeout = 0): when another session holds the lock it returns acquired=false.
func (l Locker) TryLock(ctx context.Context, name string) (func(), bool, error) {
	conn, err := l.DB.Conn(ctx)
	if err != nil {
		return nil, false, err
	}
	var rc int
	err = conn.QueryRowContext(ctx,
		`DECLARE @rc int;
		 EXEC @rc = sp_getapplock @Resource = @p1, @LockMode = N'Exclusive', @LockOwner = N'Session', @LockTimeout = 0;
		 SELECT @rc;`, LockPrefix+name).Scan(&rc)
	if err != nil {
		_ = conn.Close()
		return nil, false, fmt.Errorf("sp_getapplock: %w", err)
	}
	switch {
	case rc >= 0: // 0 granted, 1 granted after waiting
	case rc == -1: // timeout: someone else runs it
		_ = conn.Close()
		return nil, false, nil
	default:
		_ = conn.Close()
		return nil, false, fmt.Errorf("sp_getapplock returned %d", rc)
	}
	release := func() {
		rctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		var rrc int
		err := conn.QueryRowContext(rctx,
			`DECLARE @rc int; EXEC @rc = sp_releaseapplock @Resource = @p1, @LockOwner = N'Session'; SELECT @rc;`,
			LockPrefix+name).Scan(&rrc)
		if err != nil || rrc < 0 {
			// The lock may still be held by this session: never return the connection to the pool
			// (the session would re-enter its own lock). Discard it, which ends the session.
			_ = conn.Raw(func(any) error { return driver.ErrBadConn })
		}
		_ = conn.Close()
	}
	return release, true, nil
}

// Recorder writes ops.job_run through ops.job_start / ops.job_finish.
type Recorder struct{ DB *sql.DB }

// Start opens a run row and returns its id.
func (r Recorder) Start(ctx context.Context, job string) (int64, error) {
	var id int64
	if err := r.DB.QueryRowContext(ctx, `EXEC ops.job_start @job = @p1`, job).Scan(&id); err != nil {
		return 0, err
	}
	return id, nil
}

// Finish closes the run row.
func (r Recorder) Finish(ctx context.Context, id int64, ok bool, rows int64, errText string) error {
	var e any
	if errText != "" {
		e = errText
	}
	_, err := r.DB.ExecContext(ctx, `EXEC ops.job_finish @run_id = @p1, @ok = @p2, @rows = @p3, @error = @p4`, id, ok, rows, e)
	return err
}

// Retention calls ops.apply_retention and returns the rows deleted over all tables.
func Retention(log *slog.Logger, db *sql.DB) func(context.Context) (int64, error) {
	return func(ctx context.Context) (int64, error) {
		res, err := ApplyRetention(ctx, db, 0)
		var total int64
		for _, r := range res {
			total += r.RowsDeleted
			log.Info("retention", "table", r.Table, "rows_deleted", r.RowsDeleted, "cutoff", r.Cutoff.Format(time.RFC3339))
		}
		return total, err
	}
}

// IndexMaintenance calls ops.index_maintenance; rows is the number of tables processed.
func IndexMaintenance(log *slog.Logger, db *sql.DB) func(context.Context) (int64, error) {
	return func(ctx context.Context) (int64, error) {
		res, err := RunIndexMaintenance(ctx, db)
		for _, r := range res {
			log.Info("index maintenance", "table", r.Table, "indexes", r.Indexes)
		}
		return int64(len(res)), err
	}
}

// RetentionResult is one row returned by ops.apply_retention.
type RetentionResult struct {
	Table       string
	RowsDeleted int64
	Cutoff      time.Time
}

// ApplyRetention runs ops.apply_retention. batchRows 0 uses the proc default (4000).
func ApplyRetention(ctx context.Context, db *sql.DB, batchRows int) ([]RetentionResult, error) {
	q, args := `EXEC ops.apply_retention`, []any{}
	if batchRows > 0 {
		q, args = `EXEC ops.apply_retention @batch_rows = @p1`, []any{batchRows}
	}
	return retentionQuery(ctx, db, q, args...)
}

// ApplyRetentionAt runs ops.apply_retention with a fixed "now" (UTC), for tests.
func ApplyRetentionAt(ctx context.Context, db *sql.DB, now time.Time) ([]RetentionResult, error) {
	return retentionQuery(ctx, db, `EXEC ops.apply_retention @now = @p1`, now.UTC())
}

func retentionQuery(ctx context.Context, db *sql.DB, q string, args ...any) ([]RetentionResult, error) {
	rows, err := db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []RetentionResult
	for rows.Next() {
		var r RetentionResult
		if err := rows.Scan(&r.Table, &r.RowsDeleted, &r.Cutoff); err != nil {
			return out, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// IndexResult is one row returned by ops.index_maintenance.
type IndexResult struct {
	Table   string
	Indexes int
}

// RunIndexMaintenance runs ops.index_maintenance.
func RunIndexMaintenance(ctx context.Context, db *sql.DB) ([]IndexResult, error) {
	rows, err := db.QueryContext(ctx, `EXEC ops.index_maintenance`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []IndexResult
	for rows.Next() {
		var r IndexResult
		if err := rows.Scan(&r.Table, &r.Indexes); err != nil {
			return out, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// Sizes is the result of ops.size_check.
type Sizes struct{ DataFileBytes, DataUsedBytes, LogFileBytes int64 }

// SizeCheck runs ops.size_check.
func SizeCheck(ctx context.Context, db *sql.DB) (Sizes, error) {
	var s Sizes
	err := db.QueryRowContext(ctx, `EXEC ops.size_check`).Scan(&s.DataFileBytes, &s.DataUsedBytes, &s.LogFileBytes)
	return s, err
}

// DataBytes is the jobs.SizeCheck source: the allocated data file bytes.
func DataBytes(db *sql.DB) func(context.Context) (int64, error) {
	return func(ctx context.Context) (int64, error) {
		s, err := SizeCheck(ctx, db)
		return s.DataFileBytes, err
	}
}

// LastRun is the latest ops.job_run row of a job.
type LastRun struct {
	Job        string
	StartedAt  time.Time
	FinishedAt sql.NullTime
	OK         sql.NullBool
	Rows       sql.NullInt64
	Error      sql.NullString
}

// LastRuns returns the latest run of every job that has run.
func LastRuns(ctx context.Context, db *sql.DB) (map[string]LastRun, error) {
	rows, err := db.QueryContext(ctx, `
		SELECT job, started_at, finished_at, ok, [rows], error FROM (
		  SELECT *, ROW_NUMBER() OVER (PARTITION BY job ORDER BY started_at DESC, id DESC) AS rn FROM ops.job_run
		) r WHERE rn = 1`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := map[string]LastRun{}
	for rows.Next() {
		var r LastRun
		if err := rows.Scan(&r.Job, &r.StartedAt, &r.FinishedAt, &r.OK, &r.Rows, &r.Error); err != nil {
			return nil, err
		}
		out[r.Job] = r
	}
	return out, rows.Err()
}
