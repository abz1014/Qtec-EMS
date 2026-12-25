// Tests for db/migrations/0029 (plan item C-1): recounts after a review and after late data, the stored record, the
// rights, the upgrade, the way down and the precheck. guard_test.go has the rule itself.
package energy_test

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

// lateBase is old enough for the late-data trigger (about 6 days) and well inside the minute-data retention.
func lateBase() time.Time { return time.Now().Add(-10 * 24 * time.Hour).Truncate(time.Hour) }

func at(base time.Time, m int) time.Time { return base.Add(time.Duration(m) * time.Minute) }

// The late-data job must not end its recount at a rejected reading: with 10:00 = 1000, 10:10 = rejected, 10:20 = 1100
// a late 10:05 leaves the total at 100.
func TestGuardLateJobSkipsRejectedReading(t *testing.T) {
	for name, late := range map[string]int64{"below the line": 1010, "near the end value": 1090} {
		t.Run(name, func(t *testing.T) {
			e := guardEnv(t, 0)
			base := lateBase()
			tag := e.unitTag("kwh", "kWh")
			e.seq(tag, base, []int{0, 10, 20}, []int64{1000, 9000000, 1100})
			e.exec(`DELETE FROM ems_late_range`)
			e.compute(base, at(base, 60))
			e.review(tag, base, "reject", at(base, 10))
			if e.total(tag) != 100 {
				t.Fatalf("after reject: total %d", e.total(tag))
			}
			e.reading(tag, base, 5*time.Minute, late)
			e.job()
			if e.total(tag) != 100 || e.held(tag) != 0 {
				t.Fatalf("after the late reading: total %d held %d rows %s", e.total(tag), e.held(tag), show(e.rows(tag)))
			}
		})
	}
}

// Nor start it at a rejected reading.
func TestGuardLateJobStartsAtAGoodReading(t *testing.T) {
	e := guardEnv(t, 0)
	base := lateBase()
	tag := e.unitTag("kwh", "kWh")
	e.seq(tag, base, []int{0, 10, 20}, []int64{1000, 9000000, 1100})
	e.exec(`DELETE FROM ems_late_range`)
	e.compute(base, at(base, 60))
	e.review(tag, base, "reject", at(base, 10))
	e.exec(`DELETE FROM ems_recount_log`)
	e.reading(tag, base, 12*time.Minute, 1050)
	e.job()
	var from time.Time
	e.one(&from, `SELECT t_from FROM ems_recount_log WHERE tag_id = $1`, tag)
	if !from.Equal(base) || e.total(tag) != 100 {
		t.Fatalf("recount from %s (want %s), total %d", from, base, e.total(tag))
	}
}

// every20s writes n readings 20 s apart from base+10 s (none on a whole minute), the counter going up by 1 each time,
// leaving out skip.
func (e *env) every20s(tag int, base time.Time, n, skip int) {
	for i := 0; i < n; i++ {
		if i != skip {
			e.reading(tag, base, time.Duration(10+20*i)*time.Second, int64(1000+i))
		}
	}
	// one more just after a whole minute, so that a window ending up to 10 s into a minute takes part of it
	e.reading(tag, base, 245*time.Second, 1011)
}

// The counted total runs from the last reading of the first minute (the third) to the last one.
const want20s = 90 - 1 - 2

func TestGuardRejectRecountWithManyReadingsAMinute(t *testing.T) {
	for _, how := range []string{"the review's job", "recompute with the returned range"} {
		t.Run(how, func(t *testing.T) {
			e := guardEnv(t, 0)
			base := lateBase()
			tag := e.unitTag("kwh", "kWh")
			e.every20s(tag, base, 90, 8)
			e.reading(tag, base, 170*time.Second, 9000000) // the last reading of minute 2 is wrong
			e.exec(`DELETE FROM ems_late_range`)
			e.compute(base, at(base, 60))
			if e.held(tag) != 1 {
				t.Fatalf("setup: held %d", e.held(tag))
			}
			if how == "the review's job" {
				e.review(tag, base.Add(110*time.Second), "reject", base.Add(170*time.Second))
			} else {
				var from, to time.Time
				if err := e.conn.QueryRow(e.ctx, `SELECT recount_from, recount_to FROM ems_energy_review($1,$2,'reject',$3,'a','n')`,
					tag, base.Add(110*time.Second), base.Add(170*time.Second)).Scan(&from, &to); err != nil {
					t.Fatal(err)
				}
				e.exec(`CALL ems_recompute_energy_range($1, $2, $3)`, from, to, tag)
			}
			if got := e.total(tag); got != want20s {
				t.Fatalf("total %d, want %d; rows %s", got, want20s, show(e.rows(tag)))
			}
		})
	}
}

func TestGuardLateJobWithManyReadingsAMinute(t *testing.T) {
	e := guardEnv(t, 0)
	base := lateBase()
	tag := e.unitTag("kwh", "kWh")
	e.every20s(tag, base, 90, 6) // the reading at 2 min 10 s arrives late
	e.exec(`DELETE FROM ems_late_range`)
	e.compute(base, at(base, 60))
	e.reading(tag, base, 130*time.Second, 1006)
	e.job()
	if got := e.total(tag); got != want20s {
		t.Fatalf("total %d, want %d; rows %s", got, want20s, show(e.rows(tag)))
	}
}

// Every stored column of a review, written through the app's role (ems_energy_review runs with its owner's rights).
func TestGuardReviewStoresEveryColumn(t *testing.T) {
	e := guardEnv(t, 554)
	e.exec(`UPDATE energy_guard_limit SET tolerance = 2`)
	tag, other := e.unitTag("kvarh", "VARh"), e.unitTag("kvah", "kVAh")
	e.seq(tag, guardDay, []int{0, 1}, []int64{1000, 90000000})
	e.seq(other, guardDay, []int{0, 1}, []int64{100, 9000})
	e.compute(guardDay, guardDay.Add(time.Hour))
	e.exec(`UPDATE energy_held SET held_at = '2025-01-02 03:04:05+00'`)
	var unit string
	e.one(&unit, `SELECT jump_unit FROM energy_held_open WHERE tag_id = $1`, other)
	if unit != "kVAh" {
		t.Errorf("jump_unit %q", unit)
	}
	e.exec(`SET ROLE ems_app_rw`)
	e.exec(`SELECT * FROM ems_energy_review($1,$2,'reject',$3,'engineer one','checked')`, tag, guardDay, guardDay.Add(time.Minute))
	e.exec(`SELECT * FROM ems_energy_review($1,$2,'accept',NULL,'engineer two','ok')`, other, guardDay)
	e.exec(`RESET ROLE`)
	stored := func(id int) (s string) {
		e.one(&s, `SELECT concat_ws(' ', tag_id = $1, device_id, decision, prev_time = $2, prev_value, cur_time = $3, cur_value,
		  trim_scale(jump_kwh), limit_kw, tolerance, coalesce((rejected_time = $3)::text, '-'), coalesce(rejected_value::text, '-'),
		  reviewed_by, reviewed_at > now() - interval '1 minute', note, held_at = '2025-01-02 03:04:05+00', unit, limit_source)
		  FROM energy_guard_review WHERE tag_id = $1`, id, guardDay, guardDay.Add(time.Minute))
		return s
	}
	if got, want := stored(tag), "t d1 reject t 1000 t 90000000 89999 554 2 true 90000000 engineer one t checked t VARh entered"; got != want {
		t.Errorf("reject stored %q, want %q", got, want)
	}
	if got, want := stored(other), "t d1 accept t 100 t 9000 8900 554 2 - - engineer two t ok t kVAh entered"; got != want {
		t.Errorf("accept stored %q, want %q", got, want)
	}
}

func TestGuardRights(t *testing.T) {
	e := guardEnv(t, 554)
	e.spreadOn()
	zero, long, held := e.unitTag("zero", "kWh"), e.unitTag("long", "kWh"), e.unitTag("held", "kWh")
	e.seq(zero, guardDay, []int{0, 60}, []int64{1000, 1000})
	e.seq(long, guardDay, []int{0, 8 * 1440}, []int64{1000, 2000})
	e.seq(held, guardDay, []int{0, 1}, []int64{1000, 9000000})
	to := guardDay.Add(9 * 24 * time.Hour)
	e.compute(guardDay, to)
	for _, table := range []string{"energy_guard_setting", "energy_guard_limit", "energy_held", "energy_held_open",
		"energy_guard_review", "energy_zero_stretch", "energy_unallocated", "ems_late_range", "ems_recount_log"} {
		var read, write bool
		e.one(&read, `SELECT has_table_privilege('ems_app_rw', $1, 'SELECT')`, table)
		e.one(&write, `SELECT has_table_privilege('ems_app_rw', $1, 'INSERT, UPDATE, DELETE, TRUNCATE')`, table)
		if !read || write {
			t.Errorf("%s: app role read %v write %v", table, read, write)
		}
	}
	for _, f := range []string{"ems_energy_review(integer,timestamptz,text,timestamptz,text,text)", "ems_energy_guard_record(text)"} {
		var public, app bool
		e.one(&public, `SELECT has_function_privilege('public', $1, 'EXECUTE')`, f)
		e.one(&app, `SELECT has_function_privilege('ems_app_rw', $1, 'EXECUTE')`, f)
		if public || app != strings.HasPrefix(f, "ems_energy_review") {
			t.Errorf("%s: public %v app %v", f, public, app)
		}
	}
	e.exec(`SET ROLE ems_app_rw`)
	e.count(`SELECT count(*)::int FROM ems_energy($1, $2, $3, 'hour')`, []int{zero, long, held}, guardDay, to)
	if n := e.count(`SELECT count(*)::int FROM ems_energy_unallocated($1, $2, $3)`, []int{long}, guardDay, to); n == 0 {
		t.Error("no unallocated energy read")
	}
	for _, q := range []string{`DELETE FROM energy_zero_stretch`, `DELETE FROM energy_unallocated`} {
		if _, err := e.conn.Exec(e.ctx, q); sqlState(err) != "42501" {
			t.Errorf("%s: %v", q, err)
		}
	}
	e.exec(`RESET ROLE`)
}

// An interval already booked and then held leaves no row, also when it starts before the window of the run.
func TestGuardHeldIntervalLeavesEnergy1m(t *testing.T) {
	e := guardEnv(t, 0)
	e.exec(`UPDATE energy_guard_limit SET max_kw = 1000000`)
	tag := e.unitTag("kwh", "kWh")
	e.seq(tag, guardDay, []int{0, 1, 2}, []int64{1000, 5000, 5001})
	e.compute(guardDay, guardDay.Add(time.Hour))
	if e.total(tag) != 4001 {
		t.Fatalf("setup: total %d", e.total(tag))
	}
	e.exec(`UPDATE energy_guard_limit SET max_kw = 554`)
	e.compute(guardDay.Add(time.Minute), guardDay.Add(time.Hour))
	if e.total(tag) != 1 || e.held(tag) != 1 {
		t.Fatalf("total %d held %d rows %s", e.total(tag), e.held(tag), show(e.rows(tag)))
	}
}

// A run that starts after the rejected earlier reading of a held jump still removes the held row.
func TestGuardRejectRemovesHeldRowBeforeTheWindow(t *testing.T) {
	e := guardEnv(t, 0)
	tag := e.unitTag("kwh", "kWh")
	e.seq(tag, guardDay, []int{0, 1, 2}, []int64{1000000, 0, 1000010})
	e.compute(guardDay, guardDay.Add(time.Hour))
	m1 := guardDay.Add(time.Minute)
	e.exec(`SELECT * FROM ems_energy_review($1,$2,'reject',$2,'a','n')`, tag, m1)
	e.compute(guardDay.Add(2*time.Minute), guardDay.Add(time.Hour))
	if e.held(tag) != 0 || e.total(tag) != 10 {
		t.Fatalf("held %d total %d rows %s", e.held(tag), e.total(tag), show(e.rows(tag)))
	}
}

// An accept is for those two readings with those values: a changed value is judged again.
func TestGuardAcceptOnlyTheSameValues(t *testing.T) {
	for _, m := range []int{0, 1} {
		e := guardEnv(t, 554)
		tag := e.unitTag("kwh", "kWh")
		e.seq(tag, guardDay, []int{0, 1}, []int64{1000, 5000})
		e.compute(guardDay, guardDay.Add(time.Hour))
		e.review(tag, guardDay, "accept", nil)
		change := []int64{900, 6000}[m]
		e.exec(`UPDATE counter_reading SET value = $3 WHERE tag_id = $1 AND time = $2`, tag, guardDay.Add(time.Duration(m)*time.Minute), change)
		e.compute(guardDay, guardDay.Add(time.Hour))
		if e.held(tag) != 1 || e.total(tag) != 0 || e.open(tag) != 1 {
			t.Errorf("value of reading %d changed: held %d open %d total %d", m, e.held(tag), e.open(tag), e.total(tag))
		}
	}
}

// The floor of one minute, for a meter whose limit was once lower: the quick look at large jumps uses the lowest limit,
// so here only the exact rule decides.
func TestGuardOneMinuteFloor(t *testing.T) {
	e := guardEnv(t, 554)
	e.exec(`INSERT INTO energy_guard_limit(device_id, effective_from, max_kw, tolerance, source) VALUES ('d1','2000-01-01',1,1.5,'entered')`)
	e.exec(`INSERT INTO energy_guard_limit(device_id, effective_from, max_kw, tolerance, source) VALUES ('d1','2001-01-01',554,1.5,'entered')`)
	tag := e.unitTag("wh", "Wh")
	e.reading(tag, guardDay, 50*time.Second, 1000)
	e.reading(tag, guardDay, 70*time.Second, 14000) // 13 kWh in 20 s: below 554 kW x 1 min x 1.5 = 13.85
	e.compute(guardDay, guardDay.Add(time.Hour))
	if e.held(tag) != 0 || e.total(tag) != 13000 {
		t.Fatalf("held %d total %d", e.held(tag), e.total(tag))
	}
}

// Once a reading of a jump is rejected through the jump next to it, there is nothing left to decide.
func TestGuardNoReviewAfterNeighbourRejected(t *testing.T) {
	e := guardEnv(t, 0)
	tag := e.unitTag("kwh", "kWh")
	e.seq(tag, guardDay, []int{0, 1, 2}, []int64{1000000, 5000000, 9000000})
	e.compute(guardDay, guardDay.Add(time.Hour))
	m1 := guardDay.Add(time.Minute)
	e.exec(`SELECT * FROM ems_energy_review($1,$2,'reject',$3,'a','n')`, tag, guardDay, m1)
	_, err := e.conn.Exec(e.ctx, `SELECT * FROM ems_energy_review($1,$2,'accept',NULL,'b','n')`, tag, m1)
	if sqlState(err) != "23505" {
		t.Fatalf("review of the neighbour: %v", err)
	}
}

// A limit starts when it is saved (the commit), not when its transaction started.
func TestGuardLimitStartsAtTheSave(t *testing.T) {
	e := guardEnv(t, 0)
	e.exec(`BEGIN`)
	var started time.Time
	e.one(&started, `SELECT now()`)
	e.exec(`SELECT pg_sleep(0.3)`)
	e.exec(`INSERT INTO app.device_setting(device_id,key,value) VALUES ('d1','max_kw','{"v": 700}')`)
	e.exec(`COMMIT`)
	var from time.Time
	e.one(&from, `SELECT max(effective_from) FROM energy_guard_limit WHERE device_id = 'd1'`)
	if from.Sub(started) < 250*time.Millisecond {
		t.Fatalf("limit from %s, transaction started %s", from, started)
	}
}

// A held row that changes (a late reading) keeps the time it was first held.
func TestGuardHeldAtKept(t *testing.T) {
	e := guardEnv(t, 554)
	tag := e.unitTag("kwh", "kWh")
	e.seq(tag, guardDay, []int{0, 60}, []int64{1000, 3000})
	e.compute(guardDay, guardDay.Add(2*time.Hour))
	e.exec(`UPDATE energy_held SET held_at = '2025-01-02 03:04:05+00'`)
	e.reading(tag, guardDay, 30*time.Minute, 2500)
	e.compute(guardDay, guardDay.Add(2*time.Hour))
	var got string
	e.one(&got, `SELECT cur_value::text || ' ' || (held_at = '2025-01-02 03:04:05+00') FROM energy_held WHERE tag_id = $1 AND prev_time = $2`, tag, guardDay)
	if got != "2500 true" {
		t.Fatalf("held row %q", got)
	}
}

func (e *env) migrationSQL(name string) string {
	e.t.Helper()
	dir, err := pgtest.FindMigrationsDir()
	if err != nil {
		e.t.Fatal(err)
	}
	sql, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		e.t.Fatal(err)
	}
	return string(sql)
}

// down gives back the old functions, jobs and grants, leaves other settings and the reviews (still protected); up
// gives every existing meter its first limit from the beginning, so that a first saved Max kW does not count backwards.
func TestGuardDownRestoresAndUpSeedsMeters(t *testing.T) {
	e := guardEnv(t, 0)
	tag := e.unitTag("kwh", "kWh")
	e.seq(tag, guardDay, []int{0, 1}, []int64{1000, 9000000})
	e.compute(guardDay, guardDay.Add(time.Hour))
	e.review(tag, guardDay, "meter_replaced", nil)
	e.exec(`INSERT INTO app.device_setting(device_id,key,value) VALUES ('d1','rated_current_a','{"v": 100}'), ('d1','max_kw','{"v": 554}')`)
	e.exec(e.migrationSQL("0029_energy_guard.down.sql"))

	for proc, file := range map[string]string{
		"ems_late_data_job":       "0020_late_data_recompute.up.sql",
		"ems_compute_energy_tag":  "0021_gap_energy_spread.up.sql",
		"ems_energy_recent_job":   "0003_interval_energy.up.sql",
		"ems_energy_backfill_job": "0003_interval_energy.up.sql",
	} {
		var body string
		e.one(&body, `SELECT prosrc FROM pg_proc WHERE proname = $1`, proc)
		if !strings.Contains(e.migrationSQL(file), body) {
			t.Errorf("after down, %s is not the body of %s", proc, file)
		}
	}
	for _, table := range []string{"energy_zero_stretch", "energy_unallocated", "ems_late_range", "ems_recount_log"} {
		var read bool
		e.one(&read, `SELECT has_table_privilege('ems_app_rw', $1, 'SELECT')`, table)
		if read {
			t.Errorf("after down the app role still reads %s", table)
		}
	}
	var keys string
	e.one(&keys, `SELECT string_agg(key, ',') FROM app.device_setting`)
	if keys != "rated_current_a" {
		t.Errorf("settings after down: %q", keys)
	}
	if _, err := e.conn.Exec(e.ctx, `DELETE FROM energy_guard_review`); err == nil {
		t.Error("after down a review can be deleted")
	}

	e.exec(e.migrationSQL("0029_energy_guard.up.sql"))
	var first string
	e.one(&first, `SELECT string_agg(concat_ws(' ', device_id, effective_from, max_kw, source), ', ') FROM energy_guard_limit`)
	if first != "d1 -infinity 5000 default" {
		t.Fatalf("first limit rows %q", first)
	}
	e.exec(`INSERT INTO app.device_setting(device_id,key,value) VALUES ('d1','max_kw','{"v": 554}')`)
	if n := e.count(`SELECT count(*)::int FROM energy_guard_limit WHERE effective_from = '-infinity' AND source = 'default'`); n != 1 {
		t.Fatalf("the first saved Max kW replaced the first limit: %d", n)
	}
	if e.limitNow() != "554.000 1.5 entered" {
		t.Fatalf("limit %q", e.limitNow())
	}
}

// A tolerance of 0 or below is saved without an error and counts as 1.5, in the guard and in the precheck.
func TestGuardToleranceZeroOrBelow(t *testing.T) {
	for _, v := range []string{`0`, `-2`, `"2"`} {
		e := guardEnv(t, 0)
		e.exec(`INSERT INTO app.device_setting(device_id,key,value) VALUES ('d1','max_kw','{"v": 554}')`)
		e.exec(`INSERT INTO app.site_setting(site_id,key,value) VALUES ('s1','energy_guard_tolerance','{"v": 3}')`)
		e.exec(`SET ROLE ems_app_rw`)
		e.exec(`UPDATE app.site_setting SET value = jsonb_build_object('v', $1::text::jsonb)`, v)
		e.exec(`RESET ROLE`)
		// from here the guard started again, later than the readings below
		e.exec(`UPDATE energy_guard_setting SET effective_from = 'infinity'`)
		if got := e.limitNow(); got != "554.000 1.5 entered" {
			t.Errorf("tolerance %s: limit %q", v, got)
		}
		tag := e.unitTag("wh", "Wh")
		// 10 and 15 kWh in a minute: at 1.5 the minute allows 13.85 kWh, so only the second is listed
		e.seq(tag, guardDay, []int{0, 1, 2}, []int64{100, 10100, 25100})
		e.compute(guardDay, guardDay.Add(time.Hour)) // readings before the guard started: booked, so the precheck sees them
		e.exec(e.precheck())
		if n := e.count(`SELECT count(*)::int FROM ems_precheck_jumps`); n != 1 {
			t.Errorf("tolerance %s: the precheck lists %d, want 1", v, n)
		}
	}
}

func TestGuardToleranceOfAnotherSiteNotUsed(t *testing.T) {
	e := newEnv(t)
	e.exec(`INSERT INTO site(id,name) VALUES ('s2','S2')`)
	e.exec(`INSERT INTO app.site_setting(site_id,key,value) VALUES ('s2','energy_guard_tolerance','{"v": 100}')`)
	e.exec(`INSERT INTO app.device_setting(device_id,key,value) VALUES ('d1','max_kw','{"v": 554}')`)
	if got := e.limitNow(); got != "554.000 1.5 entered" {
		t.Fatalf("limit %q", got)
	}
	tag := e.unitTag("kwh", "kWh")
	e.seq(tag, guardDay, []int{0, 1}, []int64{100, 201})
	e.compute(guardDay, guardDay.Add(time.Hour))
	e.exec(e.precheck())
	if n := e.count(`SELECT count(*)::int FROM ems_precheck_jumps`); n != 1 {
		t.Fatalf("the precheck lists %d", n)
	}
}

// The guard judges by the end reading: the first gap across the upgrade is judged, though it starts before it.
func TestGuardFirstGapAcrossTheUpgradeIsJudged(t *testing.T) {
	e := guardEnv(t, 554)
	e.exec(`UPDATE energy_guard_setting SET effective_from = $1`, guardDay.Add(30*time.Minute))
	tag := e.unitTag("kwh", "kWh")
	e.seq(tag, guardDay, []int{0, 60}, []int64{1000, 3000})
	e.compute(guardDay, guardDay.Add(2*time.Hour))
	if e.held(tag) != 1 || e.total(tag) != 0 {
		t.Fatalf("held %d total %d", e.held(tag), e.total(tag))
	}
}

func TestGuardPrecheckDerivedLimitLongGapAndSummary(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	e.exec(`INSERT INTO app.device_setting(device_id,key,value) VALUES ('d1','ct_primary_a','{"v": 800}'), ('d1','line_voltage_v','{"v": 400}')`)
	short, long := e.unitTag("short", "kWh"), e.unitTag("long", "kWh")
	// 101 and 201 kWh in a minute: within 5000 kW, above the 554 kW of 800 A at 400 V
	e.seq(short, guardDay, []int{0, 1, 2}, []int64{100, 201, 402})
	e.seq(long, guardDay, []int{0, 8 * 1440}, []int64{1000, 2000000}) // a gap over 7 days: in energy_unallocated
	e.compute(guardDay, guardDay.Add(9*24*time.Hour))
	if rows, _, _ := e.unalloc(long); rows != 1 {
		t.Fatalf("setup: unallocated %d", rows)
	}
	results, err := e.conn.PgConn().Exec(e.ctx, e.precheck()).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	var sets []string // the result sets with rows, in the order printed
	for _, r := range results {
		var lines []string
		for _, row := range r.Rows {
			var cells []string
			for _, c := range row {
				cells = append(cells, string(c))
			}
			lines = append(lines, strings.Join(cells, " "))
		}
		if len(lines) > 0 {
			sets = append(sets, strings.Join(lines, "\n"))
		}
	}
	if len(sets) != 2 {
		t.Fatalf("result sets: %q", sets)
	}
	var want string
	e.one(&want, `SELECT concat_ws(' ', 'd1', 'D1', 'long', 'kWh', 1, '1999000.0', $1::timestamptz, $2::timestamptz) || E'\n'
	  || concat_ws(' ', 'd1', 'D1', 'short', 'kWh', 2, '201.0', $1::timestamptz, $3::timestamptz)`,
		guardDay, guardDay.Add(8*24*time.Hour), guardDay.Add(2*time.Minute))
	if sets[0] != want {
		t.Errorf("summary %q, want %q", sets[0], want)
	}
	if n := strings.Count(sets[1], "\n") + 1; n != 3 {
		t.Errorf("full list: %d lines %q", n, sets[1])
	}
}

// An earlier build of 0029 had no unit and limit_source: up adds them to the kept table.
func TestGuardUpAddsColumnsToAKeptReviewTable(t *testing.T) {
	e := guardEnv(t, 554)
	e.exec(e.migrationSQL("0029_energy_guard.down.sql"))
	e.exec(`ALTER TABLE energy_guard_review DROP COLUMN unit, DROP COLUMN limit_source`)
	e.exec(e.migrationSQL("0029_energy_guard.up.sql"))
	n := e.count(`SELECT count(*)::int FROM information_schema.columns
	 WHERE table_name = 'energy_guard_review' AND column_name IN ('unit', 'limit_source') AND is_nullable = 'YES'`)
	if n != 2 {
		t.Fatalf("columns: %d", n)
	}
}

// precheck returns the script without the psql commands.
func (e *env) precheck() string {
	e.t.Helper()
	var sql []string
	for _, line := range strings.Split(e.migrationSQL(filepath.Join("..", "scripts", "energy_guard_precheck.sql")), "\n") {
		if !strings.HasPrefix(line, `\`) {
			sql = append(sql, line)
		}
	}
	return strings.Join(sql, "\n")
}

func TestGuardPrecheckUsesEnteredLimitAndTolerance(t *testing.T) {
	e := newEnv(t)
	tag := e.unitTag("kwh", "kWh")
	e.seq(tag, guardDay, []int{0, 1}, []int64{100, 201}) // 101 kWh in one minute
	e.compute(guardDay, guardDay.Add(time.Hour))
	listed := func(want int, what string) {
		t.Helper()
		e.exec(e.precheck())
		if n := e.count(`SELECT count(*)::int FROM ems_precheck_jumps`); n != want {
			t.Errorf("%s: %d listed, want %d", what, n, want)
		}
	}
	listed(0, "no Max kW")
	e.exec(`INSERT INTO app.device_setting(device_id,key,value) VALUES ('d1','max_kw','{"v": 4000}')`)
	listed(1, "4000 kW x 1.5 = 100 kWh a minute")
	e.exec(`INSERT INTO app.site_setting(site_id,key,value) VALUES ('s1','energy_guard_tolerance','{"v": 2}')`)
	listed(0, "tolerance 2")
}

func TestGuardPrecheckSaysItNeeds0021(t *testing.T) {
	e := newEnv(t)
	pgtest.DownFrom(context.Background(), t, e.conn, 21)
	_, err := e.conn.Exec(e.ctx, e.precheck())
	if err == nil || !strings.Contains(err.Error(), "0021 or later") {
		t.Fatalf("below 0021: %v", err)
	}
}
