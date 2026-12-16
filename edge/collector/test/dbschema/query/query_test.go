// Package query tests migration 0004 (ems_trend, ems_energy, energy_daily_v),
// the compressed-chunk energy recompute and the Phase 3 trend performance
// check. Tests are skipped unless EMS_TEST_DSN is set.
package query

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

var karachi = time.FixedZone("PKT", 5*3600)

// setup returns a connection to a fresh migrated database with background
// jobs paused, device d1 and tag 1 (analog) and tag 2 (counter, unit Wh).
func setup(t *testing.T, timeout time.Duration) (context.Context, *pgx.Conn) {
	t.Helper()
	dsn := pgtest.New(t)
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	t.Cleanup(cancel)
	conn, err := pgx.Connect(ctx, dsn)
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close(context.Background()) })

	_, err = conn.Exec(ctx, `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs`)
	require.NoError(t, err)
	// A job may already be running; wait so it cannot race with explicit calls.
	require.Eventually(t, func() bool {
		var n int
		err := conn.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity
			WHERE datname = current_database() AND pid <> pg_backend_pid()
			AND (application_name ~ '\[[0-9]+\]$' OR backend_type ~ '\[[0-9]+\]$'
			  OR (backend_type ILIKE '%background worker%' AND application_name NOT ILIKE '%scheduler%'))`).Scan(&n)
		return err == nil && n == 0
	}, 60*time.Second, 200*time.Millisecond)

	for _, q := range []string{
		`INSERT INTO site(id, name) VALUES ('s1','Site')`,
		`INSERT INTO device(id, site_id, name, template, unit_id, connection) VALUES ('d1','s1','Meter 1','t',1,'c')`,
		`INSERT INTO tag(device_id, key) VALUES ('d1','p_total')`,
		`INSERT INTO tag(device_id, key, unit, is_counter) VALUES ('d1','energy_wh','Wh',true)`,
	} {
		_, err := conn.Exec(ctx, q)
		require.NoError(t, err, q)
	}
	return ctx, conn
}

func resolutions(ctx context.Context, t *testing.T, conn *pgx.Conn, from, to time.Time, max any) map[string]int {
	t.Helper()
	q := `SELECT resolution, count(*) FROM ems_trend(1, $1, $2` + map[bool]string{true: ", $3", false: ""}[max != nil] + `) GROUP BY 1`
	args := []any{from, to}
	if max != nil {
		args = append(args, max)
	}
	rows, err := conn.Query(ctx, q, args...)
	require.NoError(t, err)
	defer rows.Close()
	out := map[string]int{}
	for rows.Next() {
		var r string
		var n int
		require.NoError(t, rows.Scan(&r, &n))
		out[r] = n
	}
	require.NoError(t, rows.Err())
	return out
}

func TestTrendResolution(t *testing.T) {
	ctx, conn := setup(t, 2*time.Minute)
	end := time.Date(2025, 6, 1, 0, 0, 0, 0, karachi)
	// one row every 6 h for 2 years, plus every minute over the last 3 hours
	_, err := conn.Exec(ctx, `
INSERT INTO sample_1m(bucket, tag_id, avg, min, max, n_good, n_total, quality)
SELECT g, 1, 1, 0, 2, 1, 1, 0 FROM generate_series($1::timestamptz - interval '731 days', $1::timestamptz, interval '6 hours') g`, end)
	require.NoError(t, err)
	_, err = conn.Exec(ctx, `
INSERT INTO sample_1m(bucket, tag_id, avg, min, max, n_good, n_total, quality)
SELECT g, 1, 1, 0, 2, 1, 1, 0 FROM generate_series($1::timestamptz - interval '3 hours' + interval '1 minute', $1::timestamptz - interval '1 minute', interval '1 minute') g`, end)
	require.NoError(t, err)

	cases := []struct {
		name string
		span time.Duration
		max  any
		want string
	}{
		{"1h", time.Hour, nil, "1m"},
		{"2d boundary", 48 * time.Hour, nil, "1h"}, // 2880 minutes > 2000 points
		{"3d", 72 * time.Hour, nil, "1h"},
		{"60d", 60 * 24 * time.Hour, nil, "1h"},
		{"90d", 90 * 24 * time.Hour, nil, "1d"},
		{"2y", 730 * 24 * time.Hour, nil, "1d"},
		{"1h forced coarser", time.Hour, 30, "1h"},
		{"3h forced coarsest", 3 * time.Hour, 2, "1d"},
		{"3d forced daily", 72 * time.Hour, 50, "1d"},
		{"1h big limit", time.Hour, 100000, "1m"},
		{"2d big limit", 48 * time.Hour, 100000, "1m"},
	}
	for _, c := range cases {
		got := resolutions(ctx, t, conn, end.Add(-c.span), end, c.max)
		if len(got) > 0 {
			require.Equal(t, map[string]int{c.want: got[c.want]}, got, c.name)
			require.Positive(t, got[c.want], c.name)
		}
	}

	// dense, unambiguous checks: resolution label always matches the choice
	var res string
	require.NoError(t, conn.QueryRow(ctx, `SELECT resolution FROM ems_trend(1, $1, $2) LIMIT 1`, end.Add(-time.Hour), end).Scan(&res))
	require.Equal(t, "1m", res)
	require.NoError(t, conn.QueryRow(ctx, `SELECT resolution FROM ems_trend(1, $1, $2, 30) LIMIT 1`, end.Add(-time.Hour), end).Scan(&res))
	require.Equal(t, "1h", res)
	require.NoError(t, conn.QueryRow(ctx, `SELECT resolution FROM ems_trend(1, $1, $2, 2) LIMIT 1`, end.Add(-3*time.Hour), end).Scan(&res))
	require.Equal(t, "1d", res)
	require.NoError(t, conn.QueryRow(ctx, `SELECT resolution FROM ems_trend(1, $1, $2) LIMIT 1`, end.Add(-72*time.Hour), end).Scan(&res))
	require.Equal(t, "1h", res)
	require.NoError(t, conn.QueryRow(ctx, `SELECT resolution FROM ems_trend(1, $1, $2) LIMIT 1`, end.Add(-90*24*time.Hour), end).Scan(&res))
	require.Equal(t, "1d", res)
	require.NoError(t, conn.QueryRow(ctx, `SELECT resolution FROM ems_trend(1, $1, $2) LIMIT 1`, end.Add(-730*24*time.Hour), end).Scan(&res))
	require.Equal(t, "1d", res)

	// ordering and 1m row count for the last hour (60 minutes carry data)
	var n int
	var sorted bool
	require.NoError(t, conn.QueryRow(ctx, `SELECT count(*), coalesce(bool_and(ts >= lag_ts), true) FROM (
		SELECT ts, lag(ts) OVER () AS lag_ts FROM ems_trend(1, $1, $2)) x`, end.Add(-time.Hour), end).Scan(&n, &sorted))
	require.Equal(t, 60, n)
	require.True(t, sorted)
}

// seedDays seeds counter tag 2 with one reading per minute over two Karachi
// days starting at d0 (+1 minute so day 2's first interval is closed). Value
// rises 10 per minute; a reset (drop to 5) happens in the middle of day 2.
func seedDays(ctx context.Context, t *testing.T, conn *pgx.Conn, d0 time.Time) {
	t.Helper()
	_, err := conn.Exec(ctx, `
INSERT INTO counter_reading(time, tag_id, value, quality)
SELECT $1::timestamptz + k * interval '1 minute', 2,
       CASE WHEN k <= 2160 THEN 1000000 + 10 * k ELSE 5 + 10 * (k - 2161) END, 0
  FROM generate_series(0, 2880) k`, d0)
	require.NoError(t, err)
}

func TestEnergyDailyMatchesFixture(t *testing.T) {
	ctx, conn := setup(t, 2*time.Minute)
	d0 := time.Date(2025, 3, 10, 0, 0, 0, 0, karachi)
	d2 := d0.Add(48 * time.Hour)
	seedDays(ctx, t, conn, d0)
	_, err := conn.Exec(ctx, `SELECT ems_compute_energy($1, $2)`, d0, d2.Add(time.Hour))
	require.NoError(t, err)
	for _, v := range []string{"energy_1h", "energy_1d"} {
		_, err = conn.Exec(ctx, `CALL refresh_continuous_aggregate($1::regclass, $2::timestamptz, $3::timestamptz)`,
			v, d0.Add(-24*time.Hour), d2.Add(48*time.Hour))
		require.NoError(t, err)
	}

	type day struct {
		ts                        time.Time
		energy                    string
		ok, gap, reset, mins, exp int64
		complete                  bool
	}
	rows, err := conn.Query(ctx, `SELECT ts, energy::text, n_ok, n_gap, n_reset, minutes, expected_minutes, complete
		FROM ems_energy(ARRAY[2], $1, $2, 'day')`, d0, d2)
	require.NoError(t, err)
	var days []day
	for rows.Next() {
		var d day
		require.NoError(t, rows.Scan(&d.ts, &d.energy, &d.ok, &d.gap, &d.reset, &d.mins, &d.exp, &d.complete))
		days = append(days, d)
	}
	require.NoError(t, rows.Err())
	rows.Close()
	require.Len(t, days, 2)

	require.True(t, days[0].ts.Equal(d0))
	require.Equal(t, "14400", days[0].energy)
	require.EqualValues(t, 1440, days[0].ok)
	require.EqualValues(t, 1440, days[0].mins)
	require.EqualValues(t, 1440, days[0].exp)
	require.True(t, days[0].complete)

	require.Equal(t, "14390", days[1].energy) // 1439 good intervals, reset interval adds nothing
	require.EqualValues(t, 1439, days[1].ok)
	require.EqualValues(t, 1, days[1].reset)
	require.EqualValues(t, 1440, days[1].mins)
	require.False(t, days[1].complete)

	// hour grain: the hour holding the reset is incomplete, the first hour complete
	var c0, c1 bool
	require.NoError(t, conn.QueryRow(ctx, `SELECT bool_and(complete) FILTER (WHERE ts = $1), bool_and(complete) FILTER (WHERE ts = $2)
		FROM ems_energy(ARRAY[2], $3, $4, 'hour')`, d0, d0.Add(36*time.Hour), d0, d2).Scan(&c0, &c1))
	require.True(t, c0)
	require.False(t, c1)

	// month grain sums the days; March is not complete (only 2 of 31 days)
	var energy string
	var mc bool
	require.NoError(t, conn.QueryRow(ctx, `SELECT energy::text, complete FROM ems_energy(ARRAY[2], $1, $2, 'month')`, d0, d2).Scan(&energy, &mc))
	require.Equal(t, "28790", energy)
	require.False(t, mc, "the reset keeps the month incomplete")

	// expected minutes: March from d0 (22 days) when the window runs on past the month
	var exp int64
	require.NoError(t, conn.QueryRow(ctx, `SELECT expected_minutes FROM ems_energy(ARRAY[2], $1, now() + interval '400 days', 'month')
		WHERE ts = $2`, d0, time.Date(2025, 3, 1, 0, 0, 0, 0, karachi)).Scan(&exp))
	require.EqualValues(t, 22*1440, exp)

	// unknown grain
	_, err = conn.Exec(ctx, `SELECT * FROM ems_energy(ARRAY[2], $1, $2, 'week')`, d0, d2)
	require.ErrorContains(t, err, "unknown grain")

	// view
	var key, dev, devName string
	var kwh *string
	var kvarh *string
	require.NoError(t, conn.QueryRow(ctx, `SELECT tag_key, device_id, device_name, energy_kwh::text, energy_kvarh::text
		FROM energy_daily_v WHERE tag_id = 2 AND day = $1`, d0).Scan(&key, &dev, &devName, &kwh, &kvarh))
	require.Equal(t, "energy_wh", key)
	require.Equal(t, "d1", dev)
	require.Equal(t, "Meter 1", devName)
	require.NotNil(t, kwh)
	require.Equal(t, "14.4", trimZeros(*kwh))
	require.Nil(t, kvarh)
}

func trimZeros(s string) string {
	for len(s) > 0 && s[len(s)-1] == '0' {
		s = s[:len(s)-1]
	}
	if len(s) > 0 && s[len(s)-1] == '.' {
		s = s[:len(s)-1]
	}
	return s
}

func TestEnergyRecomputeOverCompressedChunks(t *testing.T) {
	ctx, conn := setup(t, 3*time.Minute)
	base := time.Now().UTC().Truncate(time.Minute).Add(-10 * 24 * time.Hour)
	// a reading every 2 minutes for 3 hours: every interval is a 2-minute gap
	_, err := conn.Exec(ctx, `
INSERT INTO counter_reading(time, tag_id, value, quality)
SELECT $1::timestamptz + k * interval '2 minutes', 2, 1000 + 10 * k, 0 FROM generate_series(0, 89) k`, base)
	require.NoError(t, err)
	to := base.Add(4 * time.Hour)
	_, err = conn.Exec(ctx, `SELECT ems_compute_energy($1, $2)`, base, to)
	require.NoError(t, err)
	var gaps int
	require.NoError(t, conn.QueryRow(ctx, `SELECT count(*) FROM energy_1m WHERE tag_id = 2 AND status = 1`).Scan(&gaps))
	require.Equal(t, 89, gaps)

	_, err = conn.Exec(ctx, `SELECT compress_chunk(c, true) FROM show_chunks('counter_reading', older_than => now() - interval '1 day') c`)
	require.NoError(t, err)
	_, err = conn.Exec(ctx, `SELECT compress_chunk(c, true) FROM show_chunks('energy_1m', older_than => now() - interval '1 day') c`)
	require.NoError(t, err)
	var ncomp int
	require.NoError(t, conn.QueryRow(ctx, `SELECT count(*) FROM timescaledb_information.chunks
		WHERE hypertable_name IN ('counter_reading','energy_1m') AND is_compressed`).Scan(&ncomp))
	require.GreaterOrEqual(t, ncomp, 2)

	// back-insert the odd minutes: 1000 + 10k + 5 sits between readings k and k+1
	_, err = conn.Exec(ctx, `
INSERT INTO counter_reading(time, tag_id, value, quality)
SELECT $1::timestamptz + k * interval '2 minutes' + interval '1 minute', 2, 1000 + 10 * k + 5, 0 FROM generate_series(0, 88) k`, base)
	require.NoError(t, err)

	var n int
	require.NoError(t, conn.QueryRow(ctx, `SELECT ems_compute_energy($1, $2)`, base, to).Scan(&n))
	require.Positive(t, n)

	var cnt, bad int
	var sum string
	require.NoError(t, conn.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE status <> 0 OR span_minutes <> 1), sum(delta)::text
		FROM energy_1m WHERE tag_id = 2`).Scan(&cnt, &bad, &sum))
	require.Equal(t, 178, cnt) // 179 readings -> 178 one-minute intervals
	require.Zero(t, bad)
	require.Equal(t, "890", sum) // last reading 1890 minus first 1000
}

func TestUpDownUp(t *testing.T) {
	ctx, conn := setup(t, 2*time.Minute)
	dir, err := pgtest.FindMigrationsDir()
	require.NoError(t, err)
	run := func(name string) {
		sql, err := os.ReadFile(filepath.Join(dir, name))
		require.NoError(t, err)
		_, err = conn.Exec(ctx, string(sql))
		require.NoError(t, err, name)
	}
	present := func() (n int) {
		require.NoError(t, conn.QueryRow(ctx, `SELECT (to_regproc('ems_trend') IS NOT NULL)::int
			+ (to_regproc('ems_energy') IS NOT NULL)::int + (to_regclass('energy_daily_v') IS NOT NULL)::int`).Scan(&n))
		return n
	}
	require.Equal(t, 3, present())
	run("0004_query_layer.down.sql")
	require.Equal(t, 0, present())
	// earlier migrations are untouched
	var n int
	require.NoError(t, conn.QueryRow(ctx, `SELECT (to_regclass('energy_1d') IS NOT NULL)::int + (to_regclass('sample_1d') IS NOT NULL)::int`).Scan(&n))
	require.Equal(t, 2, n)
	run("0004_query_layer.up.sql")
	require.Equal(t, 3, present())
	var res string
	require.NoError(t, conn.QueryRow(ctx, `SELECT coalesce((SELECT resolution FROM ems_trend(1, now() - interval '1 hour', now()) LIMIT 1), '1m')`).Scan(&res))
}

// TestTrendPerformance is the Phase 3 exit check: a 1-year trend for one tag
// returns in under 2 s. 525,600 one-minute rows, compressed, with sample_1h
// and sample_1d refreshed.
func TestTrendPerformance(t *testing.T) {
	ctx, conn := setup(t, 8*time.Minute)
	start := time.Now()
	_, err := conn.Exec(ctx, `
INSERT INTO sample_1m(bucket, tag_id, avg, min, max, n_good, n_total, quality)
SELECT g, 1, v, v - 1, v + 1, 1, 1, 0
  FROM (SELECT g, 100 + 50 * sin(extract(epoch FROM g) / 86400) AS v
          FROM generate_series(date_trunc('minute', now()) - interval '525599 minutes', date_trunc('minute', now()), interval '1 minute') g) s`)
	require.NoError(t, err)
	var rowsN int
	require.NoError(t, conn.QueryRow(ctx, `SELECT count(*) FROM sample_1m`).Scan(&rowsN))
	require.Equal(t, 525600, rowsN)
	t.Logf("generated %d rows in %s", rowsN, time.Since(start))

	start = time.Now()
	_, err = conn.Exec(ctx, `SELECT compress_chunk(c, true) FROM show_chunks('sample_1m', older_than => now() - interval '7 days') c`)
	require.NoError(t, err)
	t.Logf("compressed in %s", time.Since(start))

	start = time.Now()
	for _, v := range []string{"sample_1h", "sample_1d"} {
		_, err = conn.Exec(ctx, `CALL refresh_continuous_aggregate($1::regclass, now() - interval '400 days', now() - interval '1 hour')`, v)
		require.NoError(t, err)
	}
	t.Logf("refreshed sample_1h and sample_1d in %s", time.Since(start))

	timeIt := func(name string, from time.Duration, wantRes string, minRows int) {
		t0 := time.Now()
		rows, err := conn.Query(ctx, `SELECT ts, avg, min, max, n_good, resolution FROM ems_trend(1, now() - $1::interval, now())`, from.String())
		require.NoError(t, err)
		n, res := 0, ""
		for rows.Next() {
			var ts time.Time
			var a, mn, mx *float64
			var ng int64
			require.NoError(t, rows.Scan(&ts, &a, &mn, &mx, &ng, &res))
			n++
		}
		require.NoError(t, rows.Err())
		d := time.Since(t0)
		t.Logf("PERF %s: %d rows, resolution %s, %s", name, n, res, d)
		require.Equal(t, wantRes, res)
		require.GreaterOrEqual(t, n, minRows)
		require.Less(t, d, 2*time.Second, name)
	}
	timeIt("1 year", 365*24*time.Hour, "1d", 360)
	timeIt("60 days hourly", 60*24*time.Hour, "1h", 1400)
	timeIt("24 hours minute", 24*time.Hour, "1m", 1400)
}
