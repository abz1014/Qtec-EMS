package energy_test

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

// Owner answers of 2026-12-17 for C-9 (migration 0020).

// The tag-restricted calculation gives exactly the rows of ems_compute_energy for every meter.
func TestComputeEnergyTagEqualsAllTags(t *testing.T) {
	e := newEnv(t)
	d0 := lateStart()
	tags := []int{e.tag("plain", `{}`), e.tag("wrap", `{"rollover_modulus": 100000}`), e.tag("odd", `{"rollover_modulus": "x"}`)}
	for i, tag := range tags {
		e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality)
		        SELECT $1::timestamptz + m * interval '1 minute', $2,
		               CASE WHEN m < 700 THEN 99000 + 5*m + $3 ELSE (7*(m-700)) % 100000 END, 0
		          FROM generate_series(0, 1500) m WHERE NOT (m BETWEEN 300 AND 330) AND NOT (m BETWEEN 900 AND 904)`, d0, tag, i)
	}
	e.exec(`SELECT ems_compute_energy($1, $2)`, d0, d0.Add(26*time.Hour))
	want := e.dump()
	e.exec(`DELETE FROM energy_1m`)
	for _, tag := range tags {
		for d := d0; d.Before(d0.Add(26 * time.Hour)); d = d.Add(24 * time.Hour) {
			e.exec(`SELECT ems_compute_energy_tag($1, $2, $3)`, tag, d, minTime(d.Add(24*time.Hour), d0.Add(26*time.Hour)))
		}
	}
	if got := e.dump(); got != want || got == "" {
		t.Fatalf("tag function %s != all-tags function %s", got, want)
	}
}

func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

// Only the late meter is recounted: another meter's old rows are not rewritten with today's settings.
func TestOnlyLateMeterIsRecounted(t *testing.T) {
	e := newEnv(t)
	d0 := lateStart()
	a := e.tag("a", `{}`)
	b := e.tag("b", `{}`)
	ref := e.tag("ref", `{}`)
	// b has a counter reset (status 2)
	e.exec(lateInsert, d0, b, 0, 4320)
	e.exec(lateInsert, d0, ref, 0, 4320)
	e.exec(lateInsert, d0, a, 0, 599)
	e.exec(lateInsert, d0, a, 840, 4320)
	e.job()
	before := e.md5Rows(q1m, b)
	// today's settings would now turn b's reset into a rollover
	e.exec(`UPDATE tag SET meta = '{"rollover_modulus": 5000}'::jsonb WHERE id = $1`, b)
	e.exec(lateInsert, d0, a, 600, 839)
	e.job()
	if e.md5Rows(q1m, b) != before {
		t.Fatal("another meter's history was rewritten")
	}
	if e.md5Rows(q1m, a) != e.md5Rows(q1m, ref) {
		t.Fatal("late meter not recounted")
	}
	// the manual all-meters command is an explicit choice and does use today's settings
	e.exec(`CALL ems_recompute_energy_range($1, $2)`, d0, d0.Add(72*time.Hour))
	if e.md5Rows(q1m, b) == before {
		t.Fatal("setup: the settings change should alter an all-meters recount")
	}
}

// Every recount is logged: meter, period, energy before and after.
func TestRecountLog(t *testing.T) {
	e := newEnv(t)
	d0 := lateStart()
	a := e.tag("a", `{}`)
	ref := e.tag("ref", `{}`)
	e.exec(`UPDATE tag SET unit = 'Wh' WHERE id = $1`, a)
	e.exec(lateInsert, d0, ref, 0, 4320)
	e.exec(lateInsert, d0, a, 0, 599)
	e.exec(lateInsert, d0, a, 840, 4320)
	e.job()
	e.exec(`DELETE FROM ems_recount_log`)
	e.exec(lateInsert, d0, a, 600, 839)
	var sumBefore string
	e.one(&sumBefore, `SELECT coalesce(sum(delta) FILTER (WHERE status IN (0,1,3)),0)::text FROM energy_1m WHERE tag_id = $1`, a)
	e.job()
	var sumAfter string
	e.one(&sumAfter, `SELECT coalesce(sum(delta) FILTER (WHERE status IN (0,1,3)),0)::text FROM energy_1m WHERE tag_id = $1`, a)
	var n int
	var bef, aft, chg, kwh string
	e.one(&n, `SELECT count(*) FROM ems_recount_log WHERE tag_id = $1`, a)
	if n != 1 {
		t.Fatalf("%d log rows, want 1", n)
	}
	e.one(&bef, `SELECT energy_before::text FROM ems_recount_log WHERE tag_id = $1`, a)
	e.one(&aft, `SELECT energy_after::text FROM ems_recount_log WHERE tag_id = $1`, a)
	e.one(&chg, `SELECT energy_change::text FROM ems_recount_log WHERE tag_id = $1`, a)
	e.one(&kwh, `SELECT kwh_change::text FROM ems_recount_log WHERE tag_id = $1`, a)
	var okChg bool
	e.one(&okChg, `SELECT energy_change = $2::numeric - $3::numeric AND energy_after - energy_before = energy_change AND energy_change <> 0
	                 FROM ems_recount_log WHERE tag_id = $1`, a, sumAfter, sumBefore)
	if !okChg {
		t.Fatalf("log before/after/change %s/%s/%s, table before/after %s/%s", bef, aft, chg, sumBefore, sumAfter)
	}
	var okKwh bool
	e.one(&okKwh, `SELECT kwh_change = energy_change / 1000 FROM ems_recount_log WHERE tag_id = $1`, a)
	if !okKwh {
		t.Fatalf("kwh_change %s is not energy_change / 1000 for a Wh meter", kwh)
	}
}

// Bad-quality and empty readings are not queued.
func TestBadAndEmptyReadingsNotNoted(t *testing.T) {
	e := newEnv(t)
	a := e.tag("a", `{}`)
	d0 := lateStart()
	e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality) VALUES ($1, $2, 5, 2), ($3, $2, NULL, 0), ($4, $2, 7, 3)`,
		d0, a, d0.Add(time.Minute), d0.Add(2*time.Minute))
	var n int
	e.one(&n, `SELECT count(*) FROM ems_late_range`)
	if n != 0 {
		t.Fatalf("%d notes for bad or empty readings", n)
	}
	e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality) VALUES ($1, $2, 9, 0)`, d0.Add(3*time.Minute), a)
	e.one(&n, `SELECT count(*) FROM ems_late_range`)
	if n != 1 {
		t.Fatalf("good late reading noted %d times", n)
	}
}

// A failed or interrupted run leaves the notes, and the next run counts the same gap again.
func TestFailedRunIsRetried(t *testing.T) {
	e := newEnv(t)
	d0 := lateStart()
	a := e.tag("a", `{}`)
	ref := e.tag("ref", `{}`)
	e.exec(lateInsert, d0, ref, 0, 4320)
	e.exec(lateInsert, d0, a, 0, 599)
	e.exec(lateInsert, d0, a, 840, 4320)
	e.job()
	e.exec(lateInsert, d0, a, 600, 839)

	// a second session holds the run lock, so the recount cannot start
	c2, err := pgx.Connect(e.ctx, e.conn.Config().ConnString())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c2.Close(context.Background()) }()
	tx, err := c2.Begin(e.ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(e.ctx, `SELECT pg_advisory_xact_lock(297650028545)`); err != nil {
		t.Fatal(err)
	}
	e.exec(`SET lock_timeout = '300ms'`)
	if _, err := e.conn.Exec(e.ctx, `CALL ems_late_data_job(0, '{}')`); err == nil {
		t.Fatal("job should fail while the run lock is held")
	}
	e.exec(`RESET lock_timeout`)
	_ = tx.Rollback(e.ctx)
	var n int
	e.one(&n, `SELECT count(*) FROM ems_late_range`)
	if n != 1 {
		t.Fatalf("%d notes after the failed run, want 1", n)
	}
	e.job()
	e.one(&n, `SELECT count(*) FROM ems_late_range`)
	if n != 0 || e.md5Rows(q1m, a) != e.md5Rows(q1m, ref) {
		t.Fatalf("retry did not finish the gap (notes %d)", n)
	}
}

// At most max_days meter-days per run; the rest is re-queued and resumes, ending at the same result.
func TestRunCapResumes(t *testing.T) {
	e := newEnv(t)
	d0 := lateStart()
	a := e.tag("a", `{}`)
	ref := e.tag("ref", `{}`)
	e.exec(lateInsert, d0, ref, 0, 4320)
	// a: the first hour, then nothing for three days, then the rest: one window of about three days
	e.exec(lateInsert, d0, a, 0, 59)
	e.exec(lateInsert, d0, a, 4300, 4320)
	e.job()
	e.exec(lateInsert, d0, a, 60, 4299)
	e.exec(`CALL ems_late_data_job(0, '{"max_days": 1}')`)
	var resumed int
	e.one(&resumed, `SELECT count(*) FROM ems_late_range WHERE resume_from IS NOT NULL`)
	if resumed != 1 {
		t.Fatalf("after a capped run %d resumed notes, want 1", resumed)
	}
	for i := 0; i < 6; i++ {
		e.exec(`CALL ems_late_data_job(0, '{"max_days": 1}')`)
	}
	var left int
	e.one(&left, `SELECT count(*) FROM ems_late_range`)
	if left != 0 {
		t.Fatalf("%d notes left after repeated capped runs", left)
	}
	for name, q := range map[string]string{"energy_1m": q1m, "energy_1h": q1h, "energy_1d": q1d} {
		if got, want := e.md5Rows(q, a), e.md5Rows(q, ref); got != want || got == "" {
			t.Fatalf("%s after capped runs: %s != %s", name, got, want)
		}
	}
}

// The late limits follow the compression and retention settings, not constants.
func TestLateLimitsFollowSettings(t *testing.T) {
	e := newEnv(t)
	var s string
	age := func() string {
		e.one(&s, `SELECT ems_late_after('counter_reading', interval '7 days')::text`)
		return s
	}
	if got := age(); got != "6 days" {
		t.Fatalf("default late age %q, want 6 days (compression 7 days minus one)", got)
	}
	e.exec(`CALL remove_columnstore_policy('counter_reading')`)
	e.exec(`CALL add_columnstore_policy('counter_reading', after => interval '3 days')`)
	e.exec(`SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`)
	if got := age(); got != "2 days" {
		t.Fatalf("late age %q after compression window 3 days, want 2 days", got)
	}
	a := e.tag("a", `{}`)
	e.exec(`INSERT INTO counter_reading(time,tag_id,value,quality) VALUES (now() - interval '1 day 12 hours', $1, 1, 0), (now() - interval '3 days', $1, 2, 0)`, a)
	var n int
	e.one(&n, `SELECT count(*) FROM ems_late_range`)
	if n != 1 {
		t.Fatalf("%d notes with a 2-day limit, want 1 (only the 3-day-old row)", n)
	}

	e.one(&s, `SELECT ems_late_keep()::text`)
	if s != "730 days" {
		t.Fatalf("default retention %q", s)
	}
	e.exec(`SELECT remove_retention_policy('sample_1m')`)
	e.exec(`SELECT add_retention_policy('sample_1m', interval '100 days')`)
	e.exec(`SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`)
	e.exec(`DELETE FROM ems_late_range`)
	e.exec(`INSERT INTO counter_reading(time,tag_id,value,quality) VALUES (now() - interval '150 days', $1, 3, 0), (now() - interval '50 days', $1, 4, 0)`, a)
	e.one(&n, `SELECT count(*) FROM ems_late_range`)
	if n != 1 {
		t.Fatalf("%d notes with 100-day retention, want 1 (the 150-day-old row is past retention)", n)
	}
	e.exec(`SELECT remove_retention_policy('sample_1m')`)
	e.exec(`DELETE FROM ems_late_range`)
	e.exec(`INSERT INTO counter_reading(time,tag_id,value,quality) VALUES (now() - interval '1500 days', $1, 1, 0)`, a)
	e.one(&n, `SELECT count(*) FROM ems_late_range`)
	if n != 1 {
		t.Fatalf("%d notes without a retention policy, want 1 (no limit)", n)
	}
}

// First reading after more than 35 days offline: the gap energy reaches the hourly and daily totals.
func TestFirstReadingAfterLongOutageReachesRollups(t *testing.T) {
	e := newEnv(t)
	a := e.tag("a", `{}`)
	last := time.Now().Add(-50 * 24 * time.Hour).Truncate(time.Minute)
	e.exec(`INSERT INTO counter_reading(time,tag_id,value,quality) VALUES ($1, $2, 1000, 0), ($3, $2, 1000, 0)`, last.Add(-time.Minute), a, last)
	e.job() // old rows: noted and counted
	// ten minutes ago the meter reports again: on time, so it is not noted
	e.exec(`INSERT INTO counter_reading(time,tag_id,value,quality) VALUES (now() - interval '10 minutes', $1, 6000, 0)`, a)
	var n int
	e.one(&n, `SELECT count(*) FROM ems_late_range`)
	if n != 0 {
		t.Fatalf("on-time reading noted (%d)", n)
	}
	// what the 5-minute job does
	e.exec(`SELECT ems_compute_energy(now() - interval '2 hours', now())`)
	var total string
	q := `SELECT coalesce(sum(energy),0)::text FROM energy_1d WHERE tag_id = $1 AND bucket < now() - interval '40 days'`
	e.one(&total, q, a)
	if total != "0" {
		t.Fatalf("setup: the old bucket already holds %s", total)
	}
	e.job()
	e.one(&total, q, a)
	if total != "5000" {
		t.Fatalf("energy_1d of the gap = %s, want 5000", total)
	}
	e.one(&total, `SELECT coalesce(sum(energy),0)::text FROM energy_1h WHERE tag_id = $1 AND bucket < now() - interval '40 days'`, a)
	if total != "5000" {
		t.Fatalf("energy_1h of the gap = %s, want 5000", total)
	}
}
