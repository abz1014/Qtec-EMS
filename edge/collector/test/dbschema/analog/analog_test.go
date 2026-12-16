// Package analog tests migration 0002 (sample_1m and the sample_1h/sample_1d
// continuous aggregates, columnstore and retention policies). Tests are
// skipped unless EMS_TEST_DSN is set.
package analog

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

// setup returns a connection to a fresh migrated database with a tag (id 1)
// and all TimescaleDB background jobs paused.
func setup(t *testing.T) (context.Context, *pgx.Conn) {
	t.Helper()
	dsn := pgtest.New(t)
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	t.Cleanup(cancel)
	conn, err := pgx.Connect(ctx, dsn)
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close(context.Background()) })

	pauseJobs(ctx, t, conn)
	for _, q := range []string{
		`INSERT INTO site(id, name) VALUES ('s1','Site')`,
		`INSERT INTO device(id, site_id, name, template, unit_id, connection) VALUES ('d1','s1','D','t',1,'c')`,
		`INSERT INTO tag(device_id, key) VALUES ('d1','p_total')`,
	} {
		_, err := conn.Exec(ctx, q)
		require.NoError(t, err)
	}
	return ctx, conn
}

func pauseJobs(ctx context.Context, t *testing.T, conn *pgx.Conn) {
	t.Helper()
	_, err := conn.Exec(ctx, `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs`)
	require.NoError(t, err)
	// A job may already have started before it was paused; wait for it to end
	// so it cannot race with the manual refreshes below.
	require.Eventually(t, func() bool {
		var n int
		err := conn.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity
			WHERE datname = current_database() AND pid <> pg_backend_pid()
			AND (application_name ~ '\[[0-9]+\]$' OR backend_type ~ '\[[0-9]+\]$'
			  OR (backend_type ILIKE '%background worker%' AND application_name NOT ILIKE '%scheduler%'))`).Scan(&n)
		return err == nil && n == 0
	}, 60*time.Second, 200*time.Millisecond)
}

const insertMinute = `INSERT INTO sample_1m(bucket, tag_id, avg, min, max, n_good, n_total, quality)
VALUES ($1, 1, $2, $3, $4, $5, $6, $7)`

func ts(s string) time.Time {
	v, err := time.Parse(time.RFC3339, s)
	if err != nil {
		panic(err)
	}
	return v
}

func TestConstraints(t *testing.T) {
	ctx, conn := setup(t)
	b := ts("2026-12-01T10:00:00Z")
	cases := []struct {
		name string
		args []any
	}{
		{"quality 1 rejected", []any{b, 1.0, 1.0, 1.0, 5, 5, 1}},
		{"n_good > n_total rejected", []any{b, 1.0, 1.0, 1.0, 6, 5, 0}},
		{"avg NULL with n_good>0 rejected", []any{b, nil, nil, nil, 3, 5, 0}},
		{"avg set with n_good=0 rejected", []any{b, 1.0, 1.0, 1.0, 0, 5, 2}},
		{"min NULL with avg set rejected", []any{b, 1.0, nil, 1.0, 3, 5, 0}},
	}
	for _, c := range cases {
		_, err := conn.Exec(ctx, insertMinute, c.args...)
		require.Error(t, err, c.name)
		// A failed statement aborts nothing here (no explicit transaction).
	}
	// A valid all-bad minute is accepted.
	_, err := conn.Exec(ctx, insertMinute, b, nil, nil, nil, 0, 5, 2)
	require.NoError(t, err)
}

type agg struct {
	avg              *float64
	min, max         *float64
	nGood, nTotal, m int64
}

func readAgg(ctx context.Context, t *testing.T, conn *pgx.Conn, view string, bucket time.Time) agg {
	t.Helper()
	var a agg
	err := conn.QueryRow(ctx,
		`SELECT avg, min, max, n_good, n_total, n_minutes FROM `+view+` WHERE tag_id = 1 AND bucket = $1`, bucket).
		Scan(&a.avg, &a.min, &a.max, &a.nGood, &a.nTotal, &a.m)
	require.NoError(t, err)
	return a
}

func TestWeightedAverageAndRefresh(t *testing.T) {
	ctx, conn := setup(t)
	h := ts("2026-12-01T10:00:00Z")
	_, err := conn.Exec(ctx, insertMinute, h.Add(1*time.Minute), 10.0, 5.0, 12.0, 30, 30, 0)
	require.NoError(t, err)
	_, err = conn.Exec(ctx, insertMinute, h.Add(2*time.Minute), 20.0, 15.0, 25.0, 10, 12, 0)
	require.NoError(t, err)

	check := func(label string) {
		a := readAgg(ctx, t, conn, "sample_1h", h)
		require.NotNil(t, a.avg, label)
		require.InDelta(t, 12.5, *a.avg, 1e-9, label)
		require.InDelta(t, 5.0, *a.min, 1e-9, label)
		require.InDelta(t, 25.0, *a.max, 1e-9, label)
		require.EqualValues(t, 40, a.nGood, label)
		require.EqualValues(t, 42, a.nTotal, label)
		require.EqualValues(t, 2, a.m, label)
	}
	// Real-time aggregation: visible before any refresh.
	check("before refresh")
	_, err = conn.Exec(ctx, `CALL refresh_continuous_aggregate('sample_1h', '2026-12-01 00:00+00', '2026-12-02 00:00+00')`)
	require.NoError(t, err)
	check("after refresh")

	// All-bad hour: avg NULL, no division by zero.
	h2 := ts("2026-12-01T11:00:00Z")
	_, err = conn.Exec(ctx, insertMinute, h2, nil, nil, nil, 0, 4, 2)
	require.NoError(t, err)
	a := readAgg(ctx, t, conn, "sample_1h", h2)
	require.Nil(t, a.avg)
	require.EqualValues(t, 0, a.nGood)
}

func TestDailyBucketBoundaryKarachi(t *testing.T) {
	ctx, conn := setup(t)
	_, err := conn.Exec(ctx, insertMinute, ts("2026-12-01T19:00:00Z"), 1.0, 1.0, 1.0, 1, 1, 0)
	require.NoError(t, err)
	_, err = conn.Exec(ctx, insertMinute, ts("2026-12-01T18:59:00Z"), 2.0, 2.0, 2.0, 1, 1, 0)
	require.NoError(t, err)

	// 19:00Z is 00:00 on 2026-12-02 in Karachi (UTC+5), starting a new day.
	next := readAgg(ctx, t, conn, "sample_1d", ts("2026-12-01T19:00:00Z"))
	require.InDelta(t, 1.0, *next.avg, 1e-9)
	require.EqualValues(t, 1, next.m)
	prev := readAgg(ctx, t, conn, "sample_1d", ts("2026-11-30T19:00:00Z"))
	require.InDelta(t, 2.0, *prev.avg, 1e-9)
	require.EqualValues(t, 1, prev.m)

	_, err = conn.Exec(ctx, `CALL refresh_continuous_aggregate('sample_1d', '2026-11-29 00:00+00', '2026-12-03 00:00+00')`)
	require.NoError(t, err)
	next = readAgg(ctx, t, conn, "sample_1d", ts("2026-12-01T19:00:00Z"))
	require.InDelta(t, 1.0, *next.avg, 1e-9)
}

// ownJobs selects the policy jobs created by migration 0002 only (later
// migrations add their own continuous aggregate policies).
const ownJobs = `SELECT j.proc_name, coalesce(c.view_name, j.hypertable_name) AS target
	FROM timescaledb_information.jobs j
	LEFT JOIN timescaledb_information.continuous_aggregates c
	  ON c.materialization_hypertable_name = j.hypertable_name
	WHERE j.proc_name IN ('policy_refresh_continuous_aggregate','policy_compression','policy_retention')
	  AND coalesce(c.view_name, j.hypertable_name) IN ('sample','sample_1m','sample_1h','sample_1d')`

func TestPoliciesPresent(t *testing.T) {
	ctx, conn := setup(t)
	rows, err := conn.Query(ctx, ownJobs)
	require.NoError(t, err)
	got := map[string]int{}
	seen := map[string]bool{}
	for rows.Next() {
		var proc, ht string
		require.NoError(t, rows.Scan(&proc, &ht))
		got[proc]++
		seen[proc+"/"+ht] = true
	}
	require.NoError(t, rows.Err())
	require.Equal(t, 2, got["policy_refresh_continuous_aggregate"])
	require.Equal(t, 2, got["policy_compression"])
	require.Equal(t, 2, got["policy_retention"])
	for _, k := range []string{"policy_refresh_continuous_aggregate/sample_1h",
		"policy_refresh_continuous_aggregate/sample_1d", "policy_compression/sample", "policy_compression/sample_1m",
		"policy_retention/sample", "policy_retention/sample_1m"} {
		require.True(t, seen[k], k)
	}
}

func TestInsertIntoCompressedChunkOnConflict(t *testing.T) {
	ctx, conn := setup(t)
	b := ts("2026-11-10T10:00:00Z")
	_, err := conn.Exec(ctx, insertMinute, b, 1.0, 1.0, 1.0, 1, 1, 0)
	require.NoError(t, err)

	var n int
	require.NoError(t, conn.QueryRow(ctx, `SELECT count(compress_chunk(c)) FROM show_chunks('sample_1m') c`).Scan(&n))
	require.Equal(t, 1, n)
	var compressed bool
	require.NoError(t, conn.QueryRow(ctx,
		`SELECT is_compressed FROM timescaledb_information.chunks WHERE hypertable_name='sample_1m'`).Scan(&compressed))
	require.True(t, compressed)

	const upsert = insertMinute + ` ON CONFLICT DO NOTHING`
	// Duplicate key: ignored, original row kept.
	tag, err := conn.Exec(ctx, upsert, b, 99.0, 99.0, 99.0, 1, 1, 0)
	require.NoError(t, err)
	require.EqualValues(t, 0, tag.RowsAffected())
	// New key in the compressed chunk: inserted.
	tag, err = conn.Exec(ctx, upsert, b.Add(time.Minute), 2.0, 2.0, 2.0, 1, 1, 0)
	require.NoError(t, err)
	require.EqualValues(t, 1, tag.RowsAffected())

	var cnt int
	var avg float64
	require.NoError(t, conn.QueryRow(ctx, `SELECT count(*), max(avg) FROM sample_1m`).Scan(&cnt, &avg))
	require.Equal(t, 2, cnt)
	require.InDelta(t, 2.0, avg, 1e-9)
}

func TestUpDownUp(t *testing.T) {
	ctx, conn := setup(t)
	dir, err := pgtest.FindMigrationsDir()
	require.NoError(t, err)
	read := func(name string) string {
		b, err := os.ReadFile(filepath.Join(dir, name))
		require.NoError(t, err)
		return string(b)
	}
	up, down := read("0002_analog_aggregates.up.sql"), read("0002_analog_aggregates.down.sql")
	for _, line := range strings.Split(up+down, "\n") {
		l := strings.ToUpper(strings.TrimSpace(line))
		require.False(t, l == "BEGIN;" || l == "COMMIT;", line)
	}

	// Make the down path non-trivial: a compressed sample chunk and data.
	_, err = conn.Exec(ctx, `INSERT INTO sample(time, tag_id, value, quality) VALUES ('2026-11-10T10:00:00Z',1,1.5,0)`)
	require.NoError(t, err)
	_, err = conn.Exec(ctx, `SELECT compress_chunk(c) FROM show_chunks('sample') c`)
	require.NoError(t, err)
	_, err = conn.Exec(ctx, insertMinute, ts("2026-11-10T10:00:00Z"), 1.0, 1.0, 1.0, 1, 1, 0)
	require.NoError(t, err)

	pgtest.DownFrom(ctx, t, conn, 2) // 0002 and every later migration, descending
	var left int
	require.NoError(t, conn.QueryRow(ctx,
		`SELECT count(*) FROM pg_class WHERE relname IN ('sample_1m','sample_1h','sample_1d')`).Scan(&left))
	require.Equal(t, 0, left)
	require.NoError(t, conn.QueryRow(ctx, `SELECT count(*) FROM (`+ownJobs+`) x`).Scan(&left))
	require.Equal(t, 0, left)
	// sample is back to no columnstore, data intact.
	var cols bool
	require.NoError(t, conn.QueryRow(ctx,
		`SELECT compression_enabled FROM timescaledb_information.hypertables WHERE hypertable_name='sample'`).Scan(&cols))
	require.False(t, cols)
	require.NoError(t, conn.QueryRow(ctx, `SELECT count(*) FROM sample`).Scan(&left))
	require.Equal(t, 1, left)

	pgtest.UpFrom(ctx, t, conn, 2)
	pauseJobs(ctx, t, conn)
	_, err = conn.Exec(ctx, insertMinute, ts("2026-12-01T10:00:00Z"), 1.0, 1.0, 1.0, 1, 1, 0)
	require.NoError(t, err)
	require.NoError(t, conn.QueryRow(ctx, `SELECT count(*) FROM (`+ownJobs+`) x`).Scan(&left))
	require.Equal(t, 6, left)
}
