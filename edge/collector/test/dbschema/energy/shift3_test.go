package energy_test

import (
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Tests for db/migrations/0033 (plan item F-7) from the second review.

// A stored rule with an unusable shift time gives that site the default shifts and a warning; no site is stopped.
func TestShiftRecountSurvivesAnUnusableCalendar(t *testing.T) {
	e := newEnv(t)
	a := e.tag("a", `{}`)
	e.site("s2", "Asia/Karachi")
	e.exec(`INSERT INTO device(id,site_id,name,template,unit_id,connection) VALUES ('d2','s2','D2','t',2,'c')`)
	var b int
	e.one(&b, `INSERT INTO tag(device_id,key,is_counter) VALUES ('d2','b',true) RETURNING id`)
	e.rule("s2", nil, "06:00", `[{"name":"A","start":"6 o'clock","lengthMinutes":1440}]`)
	end := e.recentShift()
	for _, tag := range []int{a, b} {
		e.block(tag, end.Add(-time.Hour), 0, 10)
	}
	cfg := e.conn.Config().Copy()
	var warnings []string
	cfg.OnNotice = func(_ *pgconn.PgConn, n *pgconn.Notice) { warnings = append(warnings, n.Severity+" "+n.Message) }
	c, err := pgx.ConnectConfig(e.ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c.Close(e.ctx) }()
	if _, err := c.Exec(e.ctx, `CALL ems_shift_recount($1)`, end.Add(5*time.Minute)); err != nil {
		t.Fatalf("run: %v", err)
	}
	if n := e.count(`SELECT count(*) FROM ems_shift_late`); n != 0 {
		t.Fatalf("%d notes left", n)
	}
	if !strings.Contains(strings.Join(warnings, "\n"), "WARNING site s2: its shift calendar cannot be read") {
		t.Fatalf("no warning: %v", warnings)
	}
	e.rule("s2", "2000-01-01", "06:00", `[{"name":"A","lengthMinutes":1440}]`) // no start at all
	e.lastEnd("s2", kt(2026, 12, 10, 14, 1), kt(2026, 12, 10, 14, 0))
}

// Two cut windows of one meter: the run goes on at the older one.
func TestShiftRecountResumesAtTheOldestCut(t *testing.T) {
	e := newEnv(t)
	a := e.tag("a", `{}`)
	end := e.recentShift()
	e.block(a, end.Add(-60*time.Hour), 0, 0)
	e.exec(`DELETE FROM ems_shift_late`)
	for _, h := range []time.Duration{50, 30} {
		e.exec(`INSERT INTO ems_shift_late(tag_id, t_from, t_to, resume_from) VALUES ($1, $2, $3, $4)`,
			a, end.Add(-55*time.Hour), end.Add(-time.Hour), end.Add(-h*time.Hour))
	}
	e.shiftRun(end.Add(5 * time.Minute))
	var from time.Time
	e.one(&from, `SELECT t_from FROM ems_recount_log ORDER BY id LIMIT 1`)
	if !from.Equal(end.Add(-50 * time.Hour)) {
		t.Fatalf("run started at %s, want 50 h before the shift end (%s)", from, end.Add(-50*time.Hour))
	}
}

// The daily rollup of an earlier day is refreshed by the run itself.
func TestShiftRecountRefreshesTheDailyRollup(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	a, ref := e.tag("a", `{}`), e.tag("ref", `{}`)
	now := time.Now().In(karachi)
	from := kt(now.Year(), now.Month(), now.Day(), 10, 0).AddDate(0, 0, -3)
	e.block(ref, from, 0, 240)
	e.block(a, from, 0, 59)
	e.exec(`DELETE FROM ems_shift_late`)
	e.compute(from, from.Add(5*time.Hour))
	e.refreshRollups(from, from.Add(5*time.Hour))
	e.block(a, from, 60, 240)
	e.shiftRun(time.Now())
	for _, v := range []string{"energy_1h", "energy_1d"} {
		e.exec(`ALTER MATERIALIZED VIEW ` + v + ` SET (timescaledb.materialized_only = true)`)
	}
	if got, want := e.md5Rows(q1d, a), e.md5Rows(q1d, ref); got != want || got == "" {
		t.Fatalf("energy_1d %s != reference %s", got, want)
	}
}

// Two meters with different windows: the refresh covers the earlier one too.
func TestShiftRecountRefreshCoversEveryWindow(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	a, b, ref := e.tag("a", `{}`), e.tag("b", `{}`), e.tag("ref", `{}`)
	end := e.recentShift()
	early, later := end.Add(-30*time.Hour), end.Add(-4*time.Hour)
	e.block(ref, early, 0, 180)
	e.block(a, early, 0, 30)
	e.block(a, early, 180, 180)
	e.block(b, later, 0, 30)
	e.exec(`DELETE FROM ems_shift_late`)
	// the counter runs faster later, so the spread gap differs from the real hours
	e.exec(`UPDATE counter_reading SET value = value + 2000 WHERE tag_id IN ($1, $2) AND time >= $3`, a, ref, early.Add(100*time.Minute))
	e.compute(early, end)
	e.refreshRollups(early, end)
	e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality)
	        SELECT time, $1, value, quality FROM counter_reading WHERE tag_id = $2 AND time > $3 AND time < $4`,
		a, ref, early.Add(30*time.Minute), early.Add(180*time.Minute))
	e.block(b, later, 31, 60)
	e.exec(`UPDATE ems_shift_late SET noted_at = $1 WHERE tag_id = $2`, end.Add(-time.Hour), a)
	e.shiftRun(end.Add(5 * time.Minute))
	e.exec(`ALTER MATERIALIZED VIEW energy_1h SET (timescaledb.materialized_only = true)`)
	if got, want := e.md5Rows(q1h, a), e.md5Rows(q1h, ref); got != want || got == "" {
		t.Fatalf("energy_1h %s != reference %s", got, want)
	}
}

// The unit check still applies the rules of 0030, and the API login may not call it, as before.
func TestShiftUnitCheckKeepsItsRulesAndRights(t *testing.T) {
	e := newEnv(t)
	a := e.tag("a", `{}`)
	_, err := e.conn.Exec(e.ctx, `SELECT ems_check_counter_unit($1)`, a)
	if err == nil || !strings.Contains(err.Error(), "not held by the collector") {
		t.Fatalf("rules of 0030 gone: %v", err)
	}
	var may bool
	e.one(&may, `SELECT has_function_privilege('ems_app_rw', 'ems_check_counter_unit(integer,numeric)', 'execute')`)
	if may {
		t.Fatal("the check may be called by any login")
	}
	e.one(&may, `SELECT has_function_privilege('ems_app_rw', 'ems_note_shift_late()', 'execute')`)
	if may {
		t.Fatal("the trigger function may be called by any login") // the trigger itself needs no right: TestShiftNoteEdges
	}
}

// A rejected reading just after the late rows is skipped when the window's end is chosen.
func TestShiftRecountSkipsARejectedReadingAtTheEnd(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	a, ref := e.tag("a", `{}`), e.tag("ref", `{}`)
	end := e.recentShift()
	from := end.Add(-6 * time.Hour)
	for _, tag := range []int{a, ref} {
		e.block(tag, from, 0, 29)
		e.reading(tag, from, 150*time.Minute, 5) // the rejected reading
		e.exec(`INSERT INTO energy_guard_review(tag_id, device_id, decision, prev_time, prev_value, cur_time, cur_value,
		          jump_kwh, limit_kw, tolerance, rejected_time, rejected_value, reviewed_by, note)
		        VALUES ($1, 'd1', 'reject', $2, 1145, $3, 5, 1, 5000, 1.5, $3, 5, 'tester', 'wrong')`,
			tag, from.Add(29*time.Minute), from.Add(150*time.Minute))
		e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality)
		        SELECT $1::timestamptz + m * interval '1 minute', $2, 5000 + m, 0 FROM generate_series(200, 240) m`, from, tag)
	}
	e.block(ref, from, 30, 100)
	e.exec(`DELETE FROM ems_shift_late`)
	e.compute(from, end)
	e.block(a, from, 30, 100) // arrives late
	e.shiftRun(end.Add(5 * time.Minute))
	if got, want := e.md5Rows(q1m, a), e.md5Rows(q1m, ref); got != want || got == "" {
		t.Fatalf("energy_1m %s != reference %s", got, want)
	}
}

// Three meters with a three-day window each and a limit of 5 meter-days: a meter that no longer fits waits whole, so
// after every run each meter's total is the counter's difference.
func TestShiftRecountEveryRunLeavesRightTotals(t *testing.T) {
	e := newEnv(t)
	tags := []int{e.tag("a", `{}`), e.tag("b", `{}`), e.tag("c", `{}`)}
	end := e.recentShift()
	from := end.Add(-60 * time.Hour)
	for _, tag := range tags {
		e.block(tag, from, 0, 0)
		e.block(tag, from, 3600, 3600)
	}
	e.exec(`DELETE FROM ems_shift_late`)
	e.compute(from, end.Add(time.Hour))
	for i, tag := range tags {
		e.block(tag, from, 1, 3599)
		e.exec(`UPDATE ems_shift_late SET noted_at = $2 WHERE tag_id = $1`, tag, end.Add(time.Duration(i)*time.Minute))
	}
	for run := 1; run <= len(tags); run++ {
		e.exec(`CALL ems_shift_recount($1, p_max_days => 5)`, end.Add(10*time.Minute))
		for i, tag := range tags {
			if got := e.sum(tag, from, end.Add(time.Hour)); got != 18000 {
				t.Fatalf("after run %d meter %d shows %d, want 18000", run, i, got)
			}
		}
		if n := e.count(`SELECT count(*) FROM ems_shift_late`); n != len(tags)-run {
			t.Fatalf("after run %d: %d notes waiting, want %d", run, n, len(tags)-run)
		}
	}
}

// The job uses its setting max_days; kwh_change in the log is the energy after minus the energy before, in kWh.
func TestShiftRecountJobLimitAndKwhChange(t *testing.T) {
	e := newEnv(t)
	a, b := e.tag("a", `{}`), e.tag("b", `{}`)
	e.exec(`UPDATE tag SET unit = 'Wh'`)
	end := e.recentShift()
	from := end.Add(-time.Hour)
	for _, tag := range []int{a, b} {
		e.block(tag, from, 0, 0)
		e.block(tag, from, 5, 10)
	}
	e.exec(`DELETE FROM ems_shift_late`)
	e.compute(from, end)
	e.exec(`DELETE FROM ems_recount_log`)
	for _, tag := range []int{a, b} {
		e.block(tag, from, 1, 1)
		e.block(tag, from, 11, 30)
	}
	e.exec(`CALL ems_shift_recount_job(0, '{"max_days": 1}')`)
	if n := e.count(`SELECT count(DISTINCT tag_id) FROM ems_shift_late`); n != 1 {
		t.Fatalf("%d meters waiting, want 1: the job ignores max_days", n)
	}
	// 50 units were counted before (minutes 0 to 10), 150 after (0 to 30)
	if n := e.count(`SELECT count(*) FROM ems_recount_log
	                  WHERE energy_before = 50 AND energy_after = 150 AND energy_change = 100 AND kwh_change = 0.1`); n != 1 {
		t.Fatal("the logged change is not after minus before")
	}
}
