package mssqljobs

// These tests need SQL Server (EMS_TEST_MSSQL_DSN, set in mssql-ci.yml) and skip without it.
//
// How lock escalation is verified (TestRetentionBatchesBelowEscalation): SQL Server escalates a
// statement's row/page locks to a table lock once it holds about 5000 locks on one object. Sampling
// sys.dm_tran_locks while a batch runs is racy (a batch lasts milliseconds), so the test reads the
// engine's own counters instead: sys.dm_db_index_operational_stats exposes, per index,
// index_lock_promotion_attempt_count and index_lock_promotion_count (escalations tried / done).
// The test records both after seeding, runs ops.apply_retention over 20000+ old rows and requires
// that the escalation count did not move. A control (TestEscalationDetectorSeesEscalation) deletes the same amount in one
// statement and requires the counter to move, which proves the instrument works. The proc also
// refuses a batch size above 4000 (TestRetentionRejectsBadInput).

import (
	"context"
	"database/sql"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/jobs"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/mstest"
)

func ctx(t testing.TB) context.Context {
	c, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	t.Cleanup(cancel)
	return c
}

func exec(t testing.TB, db *sql.DB, q string, args ...any) {
	t.Helper()
	_, err := db.ExecContext(ctx(t), q, args...)
	require.NoError(t, err, q)
}

func scalar[T any](t testing.TB, db *sql.DB, q string, args ...any) T {
	t.Helper()
	var v T
	require.NoError(t, db.QueryRowContext(ctx(t), q, args...).Scan(&v), q)
	return v
}

func seedTags(t testing.TB, db *sql.DB) {
	t.Helper()
	exec(t, db, `INSERT INTO dbo.site (id, name) VALUES ('s1', N'Site 1')`)
	exec(t, db, `INSERT INTO dbo.device (id, site_id, name, template, unit_id, connection) VALUES ('mtr-10', 's1', N'Meter 10', 'pm5500', 10, N'tcp')`)
	exec(t, db, `INSERT INTO dbo.tag (device_id, [key], unit, is_counter) VALUES ('mtr-10', 'p_total', 'kW', 0), ('mtr-10', 'e_imp', 'Wh', 1)`)
}

// numbers expands to 1..n rows (n <= 4 million).
const numbers = `(SELECT TOP (%d) CAST(ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) - 1 AS int) AS n FROM sys.all_objects a CROSS JOIN sys.all_objects b) x`

// seedSample1m inserts count rows (one per second) starting ageStart seconds-of-age ago: the rows lie in
// [now - startDays, now - startDays + count s].
func seedSample1m(t testing.TB, db *sql.DB, count int, startDaysAgo float64) {
	t.Helper()
	exec(t, db, fmt.Sprintf(`
		INSERT INTO dbo.sample_1m (bucket, tag_id, [avg], [min], [max], n_good, n_total, quality)
		SELECT DATEADD(SECOND, n, DATEADD(SECOND, CAST(-%f * 86400 AS int), SYSUTCDATETIME())), 1, 1.0, 1.0, 1.0, 1, 1, 0 FROM `+numbers,
		startDaysAgo, count))
}

func seedSample(t testing.TB, db *sql.DB, count int, startDaysAgo float64) {
	t.Helper()
	exec(t, db, fmt.Sprintf(`
		INSERT INTO dbo.sample ([time], tag_id, value, quality)
		SELECT DATEADD(SECOND, n, DATEADD(SECOND, CAST(-%f * 86400 AS int), SYSUTCDATETIME())), 1, 1.0, 0 FROM `+numbers,
		startDaysAgo, count))
}

type promo struct{ attempts, done int64 }

func promotions(t testing.TB, db *sql.DB, table string) promo {
	t.Helper()
	var p promo
	require.NoError(t, db.QueryRowContext(ctx(t), `
		SELECT COALESCE(SUM(index_lock_promotion_attempt_count), 0), COALESCE(SUM(index_lock_promotion_count), 0)
		  FROM sys.dm_db_index_operational_stats(DB_ID(), OBJECT_ID(@p1), NULL, NULL)`, table).Scan(&p.attempts, &p.done))
	return p
}

func TestRetentionBatchesBelowEscalation(t *testing.T) {
	db := mstest.New(t).DB
	seedTags(t, db)
	exec(t, db, `UPDATE ops.retention_policy SET keep_days = 2 WHERE table_name = 'sample_1m'`) // small keep_days for the test
	const oldRows1m, newRows1m = 21000, 300
	seedSample1m(t, db, oldRows1m, 10)  // 10 days old: older than 2 d
	seedSample1m(t, db, newRows1m, 0.1) // 2.4 hours old: newer
	const oldRows, newRows = 9000, 40
	seedSample(t, db, oldRows, 120) // older than the 90 d default
	seedSample(t, db, newRows, 80)  // younger than 90 d, so kept

	before := promotions(t, db, "dbo.sample_1m")
	beforeSample := promotions(t, db, "dbo.sample")

	res, err := ApplyRetention(ctx(t), db, 0)
	require.NoError(t, err)
	got := map[string]int64{}
	for _, r := range res {
		got[r.Table] = r.RowsDeleted
	}
	require.Equal(t, map[string]int64{"sample_1m": oldRows1m, "sample": oldRows}, got)

	// Only old rows are gone.
	require.EqualValues(t, newRows1m, scalar[int64](t, db, `SELECT COUNT_BIG(*) FROM dbo.sample_1m`))
	require.EqualValues(t, 0, scalar[int64](t, db, `SELECT COUNT_BIG(*) FROM dbo.sample_1m WHERE bucket < DATEADD(DAY, -2, SYSUTCDATETIME())`))
	require.EqualValues(t, newRows, scalar[int64](t, db, `SELECT COUNT_BIG(*) FROM dbo.sample`))
	require.EqualValues(t, 0, scalar[int64](t, db, `SELECT COUNT_BIG(*) FROM dbo.sample WHERE [time] < DATEADD(DAY, -90, SYSUTCDATETIME())`))

	// No lock escalation was done on either table. Only the "done" counter is asserted: the attempt
	// counter is logged for information (the preceding bulk seeding also counts there).
	after := promotions(t, db, "dbo.sample_1m")
	afterSample := promotions(t, db, "dbo.sample")
	t.Logf("lock promotions sample_1m before %+v after %+v; sample before %+v after %+v", before, after, beforeSample, afterSample)
	require.Equal(t, before.done, after.done, "ops.apply_retention escalated locks on dbo.sample_1m")
	require.Equal(t, beforeSample.done, afterSample.done, "ops.apply_retention escalated locks on dbo.sample")

	// A second run finds nothing to delete.
	res, err = ApplyRetention(ctx(t), db, 0)
	require.NoError(t, err)
	for _, r := range res {
		require.Zero(t, r.RowsDeleted, r.Table)
	}
}

func TestEscalationDetectorSeesEscalation(t *testing.T) {
	db := mstest.New(t).DB
	seedTags(t, db)
	seedSample1m(t, db, 21000, 10)
	before := promotions(t, db, "dbo.sample_1m")
	// One statement deleting 21000 rows with row locks holds far more than 5000 locks: it must escalate.
	exec(t, db, `DELETE FROM dbo.sample_1m WITH (ROWLOCK) WHERE bucket < DATEADD(DAY, -2, SYSUTCDATETIME())`)
	after := promotions(t, db, "dbo.sample_1m")
	require.Greater(t, after.done, before.done, "control delete did not escalate, so the counter is not a usable detector")
}

func TestRetentionBatchSize(t *testing.T) {
	db := mstest.New(t).DB
	seedTags(t, db)
	exec(t, db, `UPDATE ops.retention_policy SET keep_days = 2 WHERE table_name = 'sample_1m'`)
	seedSample1m(t, db, 1000, 10)
	// Tiny batches still delete everything (loop until no old rows remain).
	res, err := ApplyRetention(ctx(t), db, 7)
	require.NoError(t, err)
	require.Len(t, res, 2)
	require.EqualValues(t, 0, scalar[int64](t, db, `SELECT COUNT_BIG(*) FROM dbo.sample_1m`))

	// Exact multiple of the batch size: the loop must still terminate.
	seedSample1m(t, db, 8000, 10)
	res, err = ApplyRetention(ctx(t), db, 4000)
	require.NoError(t, err)
	for _, r := range res {
		if r.Table == "sample_1m" {
			require.EqualValues(t, 8000, r.RowsDeleted)
		}
	}
}

func TestRetentionRejectsBadInput(t *testing.T) {
	db := mstest.New(t).DB
	for _, n := range []int{-1, 4001, 100000} {
		_, err := db.ExecContext(ctx(t), `EXEC ops.apply_retention @batch_rows = @p1`, n)
		require.ErrorContains(t, err, "must be between 1 and 4000", n)
	}
	// Inside a caller transaction: refused, locks would pile up.
	conn, err := db.Conn(ctx(t))
	require.NoError(t, err)
	defer func() { _ = conn.Close() }()
	_, err = conn.ExecContext(ctx(t), `BEGIN TRANSACTION`)
	require.NoError(t, err)
	_, err = conn.ExecContext(ctx(t), `EXEC ops.apply_retention`)
	require.ErrorContains(t, err, "must not run inside a transaction")
	_, _ = conn.ExecContext(ctx(t), `IF @@TRANCOUNT > 0 ROLLBACK`)

	// A policy row for a table that does not exist fails before anything is deleted.
	exec(t, db, `INSERT INTO ops.retention_policy (table_name, keep_days) VALUES ('no_such_table', 1)`)
	_, err = db.ExecContext(ctx(t), `EXEC ops.apply_retention`)
	require.ErrorContains(t, err, "does not exist")
}

func TestRetentionPolicyRows(t *testing.T) {
	db := mstest.New(t).DB
	seedTags(t, db)
	// energy_1m is not in the policy: kept forever however old.
	exec(t, db, `INSERT INTO dbo.counter_reading ([time], tag_id, value, quality) VALUES ('2001-01-01T00:00:00', 2, 1, 0)`)
	// A policy row for another table is honoured: the time column is found by name.
	exec(t, db, `INSERT INTO ops.retention_policy (table_name, keep_days) VALUES ('counter_reading', 30)`)
	seedSample1m(t, db, 10, 800) // older than 730 d
	res, err := ApplyRetention(ctx(t), db, 0)
	require.NoError(t, err)
	got := map[string]int64{}
	for _, r := range res {
		got[r.Table] = r.RowsDeleted
	}
	require.Equal(t, map[string]int64{"counter_reading": 1, "sample": 0, "sample_1m": 10}, got)
}

// The jobs run as ems_sync (member of ems_sync_role): the procs work, direct table writes do not.
func TestProcsRunAsSyncRole(t *testing.T) {
	db := mstest.New(t).DB
	seedTags(t, db)
	exec(t, db, `UPDATE ops.retention_policy SET keep_days = 2 WHERE table_name = 'sample_1m'`)
	seedSample1m(t, db, 100, 10)
	exec(t, db, `CREATE USER ems_h6_tester WITHOUT LOGIN`)
	exec(t, db, `ALTER ROLE ems_sync_role ADD MEMBER ems_h6_tester`)

	conn, err := db.Conn(ctx(t))
	require.NoError(t, err)
	defer func() { _ = conn.Close() }()
	run := func(q string) error { _, err := conn.ExecContext(ctx(t), q); return err }
	require.NoError(t, run(`EXECUTE AS USER = 'ems_h6_tester'`))
	defer func() { _ = run(`REVERT`) }()

	require.NoError(t, run(`EXEC ops.apply_retention`))
	require.NoError(t, run(`EXEC ops.index_maintenance`))
	require.NoError(t, run(`EXEC ops.size_check`))
	require.NoError(t, run(`DECLARE @t TABLE (id bigint); INSERT @t EXEC ops.job_start @job = 'retention'`))
	require.NoError(t, run(`SELECT COUNT(*) FROM ops.job_run`))
	require.ErrorContains(t, run(`DELETE FROM dbo.sample_1m`), "permission was denied")
	require.ErrorContains(t, run(`ALTER INDEX ALL ON dbo.sample_1m REORGANIZE`), "permission")
}

func TestIndexMaintenanceAndSizeCheck(t *testing.T) {
	db := mstest.New(t).DB
	seedTags(t, db)
	seedSample1m(t, db, 500, 0.1)
	res, err := RunIndexMaintenance(ctx(t), db)
	require.NoError(t, err)
	tables := map[string]int{}
	for _, r := range res {
		tables[r.Table] = r.Indexes
	}
	for _, name := range []string{"sample", "counter_reading", "event", "sample_1m", "sample_1h", "sample_1d", "energy_1m", "energy_1h", "energy_1d"} {
		require.Contains(t, tables, name)
	}
	require.Equal(t, 1, tables["sample_1m"])
	require.Equal(t, 3, tables["event"]) // PK + two indexes

	s, err := SizeCheck(ctx(t), db)
	require.NoError(t, err)
	require.Greater(t, s.DataFileBytes, int64(0))
	require.Greater(t, s.DataUsedBytes, int64(0))
	require.LessOrEqual(t, s.DataUsedBytes, s.DataFileBytes)
	require.Greater(t, s.LogFileBytes, int64(0))
	require.Zero(t, s.DataFileBytes%8192)

	// Real size source plus a cap chosen from it: the alarm fires at 80 percent and not below.
	src := DataBytes(db)
	r, err := jobs.SizeCheck{Source: src, MaxBytes: s.DataFileBytes * 10 / 9}.Check(ctx(t)) // size is 90 percent of the cap
	require.NoError(t, err)
	require.True(t, r.Alarm)
	r, err = jobs.SizeCheck{Source: src, MaxBytes: s.DataFileBytes * 2}.Check(ctx(t)) // 50 percent
	require.NoError(t, err)
	require.False(t, r.Alarm)
}

func newScheduler(t *testing.T, db *sql.DB, jb ...jobs.Job) *jobs.Scheduler {
	t.Helper()
	s, err := jobs.New(jobs.Options{Jobs: jb, Locker: Locker{db}, Recorder: Recorder{db}, Log: slog.New(slog.NewTextHandler(testWriter{t}, nil))})
	require.NoError(t, err)
	return s
}

type testWriter struct{ t *testing.T }

func (w testWriter) Write(p []byte) (int, error) {
	w.t.Log(strings.TrimRight(string(p), "\n"))
	return len(p), nil
}

func TestJobRunRecorded(t *testing.T) {
	db := mstest.New(t).DB
	seedTags(t, db)
	exec(t, db, `UPDATE ops.retention_policy SET keep_days = 2 WHERE table_name = 'sample_1m'`)
	seedSample1m(t, db, 5000, 10)
	log := slog.New(slog.NewTextHandler(testWriter{t}, nil))
	daily, err := jobs.Daily("03:30", jobs.Karachi())
	require.NoError(t, err)
	boom := fmt.Errorf("boom")
	s := newScheduler(t, db,
		jobs.Job{Name: "retention", Schedule: daily, Run: Retention(log, db)},
		jobs.Job{Name: "index_maintenance", Schedule: daily, Run: IndexMaintenance(log, db)},
		jobs.Job{Name: "failing", Schedule: daily, Run: func(context.Context) (int64, error) { return 3, boom }},
	)
	// A run left open by a dead runner is closed as abandoned when the next run starts.
	exec(t, db, `INSERT INTO ops.job_run (job) VALUES ('retention')`)

	res, err := s.RunNow(ctx(t), "retention")
	require.NoError(t, err)
	require.Equal(t, jobs.StatusOK, res.Status, "%v", res.Err)
	require.EqualValues(t, 5000, res.Rows)

	var ok sql.NullBool
	var rows sql.NullInt64
	var finished sql.NullTime
	var errText sql.NullString
	require.NoError(t, db.QueryRowContext(ctx(t), `SELECT ok, [rows], finished_at, error FROM ops.job_run WHERE id = @p1`, res.RunID).Scan(&ok, &rows, &finished, &errText))
	require.True(t, ok.Valid && ok.Bool)
	require.EqualValues(t, 5000, rows.Int64)
	require.True(t, finished.Valid)
	require.False(t, errText.Valid)
	require.EqualValues(t, 1, scalar[int64](t, db, `SELECT COUNT_BIG(*) FROM ops.job_run WHERE job = 'retention' AND ok = 0 AND error LIKE 'abandoned:%'`))

	res, _ = s.RunNow(ctx(t), "index_maintenance")
	require.Equal(t, jobs.StatusOK, res.Status, "%v", res.Err)
	require.EqualValues(t, 9, res.Rows)

	res, _ = s.RunNow(ctx(t), "failing")
	require.Equal(t, jobs.StatusFailed, res.Status)
	require.NoError(t, db.QueryRowContext(ctx(t), `SELECT ok, [rows], error FROM ops.job_run WHERE id = @p1`, res.RunID).Scan(&ok, &rows, &errText))
	require.True(t, ok.Valid && !ok.Bool)
	require.EqualValues(t, 3, rows.Int64)
	require.Equal(t, "boom", errText.String)

	last, err := LastRuns(ctx(t), db)
	require.NoError(t, err)
	require.True(t, last["retention"].OK.Bool)
	require.False(t, last["failing"].OK.Bool)
}

func TestApplockPreventsConcurrentRun(t *testing.T) {
	env := mstest.New(t)
	db := env.DB
	hourly, err := jobs.Every(time.Hour)
	require.NoError(t, err)
	started, release := make(chan struct{}), make(chan struct{})
	first := newScheduler(t, db, jobs.Job{Name: "locktest", Schedule: hourly, Run: func(context.Context) (int64, error) {
		close(started)
		<-release
		return 1, nil
	}})
	// The second runner is a separate pool (as another emsdb process would be).
	other := env.Open(t)
	var ran int
	second := newScheduler(t, other, jobs.Job{Name: "locktest", Schedule: hourly, Run: func(context.Context) (int64, error) {
		ran++
		return 1, nil
	}})

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		res, _ := first.RunNow(ctx(t), "locktest")
		require.Equal(t, jobs.StatusOK, res.Status, "%v", res.Err)
	}()
	<-started
	res, err := second.RunNow(ctx(t), "locktest")
	require.NoError(t, err)
	require.Equal(t, jobs.StatusSkipped, res.Status)
	require.Zero(t, ran, "the second runner must not execute the job while the first holds the lock")
	require.EqualValues(t, 1, scalar[int64](t, db, `SELECT COUNT_BIG(*) FROM ops.job_run WHERE job = 'locktest'`), "a skipped attempt writes no job_run row")
	// While the first runner holds it, the lock is not grantable to a third session.
	require.EqualValues(t, 0, scalar[int](t, other, `SELECT APPLOCK_TEST('public', @p1, 'Exclusive', 'Session')`, LockPrefix+"locktest"))
	close(release)
	wg.Wait()

	// Released: the other runner can now run it, and the lock is free again afterwards.
	res, _ = second.RunNow(ctx(t), "locktest")
	require.Equal(t, jobs.StatusOK, res.Status, "%v", res.Err)
	require.Equal(t, 1, ran)
	require.EqualValues(t, 1, scalar[int](t, other, `SELECT APPLOCK_TEST('public', @p1, 'Exclusive', 'Session')`, LockPrefix+"locktest"))
}

// A batch of 4000 rows holds fewer locks than the escalation threshold (about 5000 locks on one
// object). Measured directly: run one batch statement in an open transaction and count the locks of
// the session in sys.dm_tran_locks before rolling back. This is the deterministic half of the check;
// the promotion counters in TestRetentionBatchesBelowEscalation are the end-to-end half.
func TestBatchHoldsFewerLocksThanEscalationThreshold(t *testing.T) {
	db := mstest.New(t).DB
	seedTags(t, db)
	seedSample1m(t, db, 9000, 10)
	conn, err := db.Conn(ctx(t))
	require.NoError(t, err)
	defer func() { _ = conn.Close() }()
	_, err = conn.ExecContext(ctx(t), `BEGIN TRANSACTION`)
	require.NoError(t, err)
	defer func() { _, _ = conn.ExecContext(context.Background(), `IF @@TRANCOUNT > 0 ROLLBACK`) }()
	// The statement of ops.apply_retention for a 4000-row batch.
	res, err := conn.ExecContext(ctx(t), `DELETE TOP (4000) FROM dbo.sample_1m WHERE bucket < DATEADD(DAY, -2, SYSUTCDATETIME())`)
	require.NoError(t, err)
	n, _ := res.RowsAffected()
	require.EqualValues(t, 4000, n)
	var total, keys, pages int
	require.NoError(t, conn.QueryRowContext(ctx(t), `
		SELECT COUNT(*), COALESCE(SUM(CASE WHEN resource_type IN ('KEY', 'RID') THEN 1 END), 0), COALESCE(SUM(CASE WHEN resource_type = 'PAGE' THEN 1 END), 0)
		  FROM sys.dm_tran_locks WHERE request_session_id = @@SPID AND resource_database_id = DB_ID() AND resource_type <> 'DATABASE'`).Scan(&total, &keys, &pages))
	t.Logf("locks held by one 4000-row batch: total %d (row/key %d, page %d)", total, keys, pages)
	require.Less(t, total, 5000, "a 4000-row batch must stay below the lock escalation threshold")
}
