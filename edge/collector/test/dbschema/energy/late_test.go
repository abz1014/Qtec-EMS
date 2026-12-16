package energy_test

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

// Tests for db/migrations/0016 (plan item C-9, gap DB-H6): readings that arrive later than the
// 8-day job window are turned into energy and the rollups are refreshed.

// lateWindow is 3 days that start 20 days ago at local midnight. Minute m (0 .. 4320) has the value
// 1000 + 5m, except from minute 700 on, where the counter was reset: 7*(m-700). Minutes 750..759 are
// missing (a real gap). The "late block" is minutes 600..839 (it holds the reset).
const lateInsert = `
INSERT INTO counter_reading(time, tag_id, value, quality)
SELECT $1::timestamptz + m * interval '1 minute', $2,
       CASE WHEN m < 700 THEN 1000 + 5*m ELSE 7*(m-700) END, 0
  FROM generate_series(0, 4320) m
 WHERE NOT (m BETWEEN 750 AND 759) AND m BETWEEN $3 AND $4`

func lateStart() time.Time {
	n := time.Now().In(karachi).AddDate(0, 0, -20)
	return time.Date(n.Year(), n.Month(), n.Day(), 0, 0, 0, 0, karachi)
}

func (e *env) job() {
	e.t.Helper()
	e.exec(`CALL ems_late_data_job(0, '{}')`)
}

func (e *env) md5Rows(q string, tag int) string {
	e.t.Helper()
	var s string
	e.one(&s, `SELECT coalesce(md5(string_agg(x::text, '|' ORDER BY x.bucket)), '') FROM (`+q+`) x`, tag)
	return s
}

const (
	q1m = `SELECT bucket, delta, span_minutes, status, prev_value, cur_value, prev_time, cur_time FROM energy_1m WHERE tag_id = $1`
	q1h = `SELECT bucket, energy, n_ok, n_gap, n_reset, minutes FROM energy_1h WHERE tag_id = $1`
	q1d = `SELECT bucket, energy, n_ok, n_gap, n_reset, minutes FROM energy_1d WHERE tag_id = $1`
)

func (e *env) compressAll() {
	e.t.Helper()
	e.exec(`SELECT compress_chunk(c, if_not_compressed => true) FROM show_chunks('counter_reading') c`)
	e.exec(`SELECT compress_chunk(c, if_not_compressed => true) FROM show_chunks('energy_1m') c`)
	var n int
	e.one(&n, `SELECT count(*) FROM timescaledb_information.chunks WHERE hypertable_name IN ('counter_reading','energy_1m') AND is_compressed`)
	if n < 2 {
		e.t.Fatalf("setup: only %d compressed chunks", n)
	}
}

func TestLateDataRecomputed(t *testing.T) {
	e := newEnv(t)
	a := e.tag("a", `{}`) // receives the block late
	b := e.tag("b", `{}`) // reference: the same readings, all on time
	d0 := lateStart()

	e.exec(lateInsert, d0, b, 0, 4320)
	e.exec(lateInsert, d0, a, 0, 599)
	e.exec(lateInsert, d0, a, 840, 4320)

	// the first insert is itself older than 6 days, so it is noted; the job turns it into energy
	var noted int
	e.one(&noted, `SELECT count(*) FROM ems_late_range WHERE kind = 'counter'`)
	if noted != 3 {
		t.Fatalf("noted %d ranges, want 3 (one per insert statement and tag)", noted)
	}
	e.job()
	e.one(&noted, `SELECT count(*) FROM ems_late_range`)
	if noted != 0 {
		t.Fatalf("%d notes left after the job", noted)
	}
	e.compressAll()

	// the block arrives after the aggregates ran and the chunks were compressed
	e.exec(lateInsert, d0, a, 600, 839)
	e.one(&noted, `SELECT count(*) FROM ems_late_range`)
	if noted != 1 {
		t.Fatalf("late block noted %d times, want 1", noted)
	}
	// before the fix the totals stay wrong: the gap interval carries a reset, the reset minute is lost
	if e.md5Rows(q1m, a) == e.md5Rows(q1m, b) {
		t.Fatal("test setup: A already equals the reference before the job")
	}

	// run it the way the scheduler does
	var jobID int
	e.one(&jobID, `SELECT job_id FROM timescaledb_information.jobs WHERE proc_name = 'ems_late_data_job'`)
	e.exec(`CALL run_job($1)`, jobID)
	for name, q := range map[string]string{"energy_1m": q1m, "energy_1h": q1h, "energy_1d": q1d} {
		if got, want := e.md5Rows(q, a), e.md5Rows(q, b); got != want || got == "" {
			t.Fatalf("%s: late tag %s != reference %s", name, got, want)
		}
	}
	var resets int
	e.one(&resets, `SELECT count(*) FROM energy_1m WHERE tag_id = $1 AND status = 2`, a)
	if resets != 1 {
		t.Fatalf("expected the one counter reset inside the late block, got %d", resets)
	}
	e.one(&noted, `SELECT count(*) FROM ems_late_range`)
	if noted != 0 {
		t.Fatalf("%d notes left after the second job", noted)
	}

	// idempotent: another run, and a forced second recompute of the same range, change nothing
	before := [3]string{e.md5Rows(q1m, a), e.md5Rows(q1h, a), e.md5Rows(q1d, a)}
	e.job()
	e.exec(`CALL ems_recompute_energy_range($1, $2)`, d0, d0.Add(72*time.Hour))
	after := [3]string{e.md5Rows(q1m, a), e.md5Rows(q1h, a), e.md5Rows(q1d, a)}
	if before != after {
		t.Fatalf("second run changed the data: %v -> %v", before, after)
	}
	var dups int
	e.one(&dups, `SELECT count(*) FROM (SELECT 1 FROM energy_1m WHERE tag_id=$1 GROUP BY bucket HAVING count(*)>1) z`, a)
	if dups != 0 {
		t.Fatal("duplicate energy_1m buckets")
	}
}

// A reading that arrives after the newest stored reading of a tag (nothing follows it) and one that
// splits an existing gap are both handled; the interval to the next reading is rebuilt too.
func TestLateReadingSplitsGapAndHeadTail(t *testing.T) {
	e := newEnv(t)
	a := e.tag("a", `{}`)
	b := e.tag("b", `{}`)
	d0 := lateStart()
	e.exec(lateInsert, d0, b, 0, 4320)
	e.exec(lateInsert, d0, a, 0, 100)
	e.exec(lateInsert, d0, a, 200, 300)
	e.job()
	e.exec(lateInsert, d0, a, 101, 199)
	e.exec(lateInsert, d0, a, 301, 4320)
	e.job()
	if got, want := e.md5Rows(q1m, a), e.md5Rows(q1m, b); got != want {
		t.Fatalf("energy_1m %s != reference %s", got, want)
	}
	if got, want := e.md5Rows(q1d, a), e.md5Rows(q1d, b); got != want {
		t.Fatalf("energy_1d %s != reference %s", got, want)
	}
}

// Data that is not late is never noted and the job leaves it alone.
func TestOnTimeDataNotNoted(t *testing.T) {
	e := newEnv(t)
	a := e.tag("a", `{}`)
	e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality)
	        SELECT g, $1, 1000 + 5*extract(epoch FROM now() - g)::bigint/60, 0
	          FROM generate_series(now() - interval '5 days', now() - interval '1 hour', interval '1 minute') g`, a)
	var noted int
	e.one(&noted, `SELECT count(*) FROM ems_late_range`)
	if noted != 0 {
		t.Fatalf("on-time rows were noted (%d)", noted)
	}
	e.exec(`SELECT ems_compute_energy(now() - interval '6 days', now())`)
	before := e.md5Rows(q1m, a)
	e.job()
	if e.md5Rows(q1m, a) != before {
		t.Fatal("job changed on-time energy")
	}
}

// Old 1-minute analog rows older than the 35-day rollup policy window reach sample_1h / sample_1d.
func TestLateAnalogRollupRefreshed(t *testing.T) {
	e := newEnv(t)
	var tag int
	e.one(&tag, `INSERT INTO tag(device_id,key,is_counter) VALUES ('d1','p',false) RETURNING id`)
	day := lateStart().AddDate(0, 0, -30) // about 50 days ago
	// the rollup was refreshed (with one row three days later) before the block arrived
	e.exec(`INSERT INTO sample_1m(bucket, tag_id, avg, min, max, n_good, n_total, quality) VALUES ($1, $2, 1, 1, 1, 1, 1, 0)`, day.AddDate(0, 0, 3), tag)
	e.exec(`CALL refresh_continuous_aggregate('sample_1d', $1::timestamptz, $2::timestamptz)`, day.AddDate(0, 0, -5), day.AddDate(0, 0, 5))
	e.exec(`INSERT INTO sample_1m(bucket, tag_id, avg, min, max, n_good, n_total, quality)
	        SELECT $1::timestamptz + m * interval '1 minute', $2, 10, 10, 10, 1, 1, 0 FROM generate_series(0, 59) m`, day, tag)
	var noted int
	e.one(&noted, `SELECT count(*) FROM ems_late_range WHERE kind = 'sample'`)
	if noted != 2 { // the seed row and the block
		t.Fatalf("noted %d, want 2", noted)
	}
	var minutes int
	q := `SELECT coalesce(sum(n_minutes),0) FROM sample_1d WHERE tag_id = $1 AND bucket >= $2 AND bucket < $3`
	e.one(&minutes, q, tag, day.AddDate(0, 0, -1), day.AddDate(0, 0, 2))
	if minutes != 0 {
		t.Fatalf("setup: sample_1d already has %d minutes", minutes)
	}
	e.job()
	e.one(&minutes, q, tag, day.AddDate(0, 0, -1), day.AddDate(0, 0, 2))
	if minutes != 60 {
		t.Fatalf("sample_1d minutes = %d, want 60", minutes)
	}
	e.one(&noted, `SELECT count(*) FROM ems_late_range`)
	if noted != 0 {
		t.Fatalf("%d notes left", noted)
	}
}

func TestLateMigrationDownUp(t *testing.T) {
	dsn := pgtest.New(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close(context.Background()) }()
	count := func() (n int) {
		if err := conn.QueryRow(ctx, `SELECT (SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'ems_note_late%')
		  + (SELECT count(*) FROM pg_proc WHERE proname IN ('ems_late_data_job','ems_recompute_energy_range','ems_refresh_late_cagg','ems_note_late_counter','ems_note_late_sample'))
		  + (SELECT count(*) FROM timescaledb_information.jobs WHERE proc_name='ems_late_data_job')
		  + (SELECT count(*) FROM pg_class WHERE relname='ems_late_range')`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return
	}
	const objects = 2 + 5 + 1 + 1
	if n := count(); n != objects {
		t.Fatalf("after up: %d objects, want %d", n, objects)
	}
	pgtest.DownFrom(ctx, t, conn, 16)
	if n := count(); n != 0 {
		t.Fatalf("after down: %d objects left", n)
	}
	pgtest.UpFrom(ctx, t, conn, 16)
	if n := count(); n != objects {
		t.Fatalf("after up again: %d objects, want %d", n, objects)
	}
}
