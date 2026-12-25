// Tests for db/migrations/0029 (plan item C-1, OD-01): the Max kW guard. A jump of a kWh counter bigger than
// Max kW x hours between the two readings x tolerance is held out of every total until it is reviewed.
package energy_test

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

var guardDay = time.Date(2025, 3, 10, 10, 0, 0, 0, karachi)

// guardEnv judges readings of any date; maxKW > 0 is the limit of meter d1 from the beginning (else 5000 kW).
func guardEnv(t *testing.T, maxKW float64) *env {
	t.Helper()
	e := newEnv(t)
	e.exec(`UPDATE energy_guard_setting SET effective_from = '-infinity'`)
	if maxKW > 0 {
		e.exec(`UPDATE energy_guard_limit SET max_kw = $1, source = 'entered' WHERE device_id = 'd1'`, maxKW)
	}
	return e
}

func (e *env) unitTag(key, unit string) int {
	id := e.tag(key, `{}`)
	e.exec(`UPDATE tag SET unit = $2 WHERE id = $1`, id, unit)
	return id
}

// seq inserts readings at base + the given minutes.
func (e *env) seq(tag int, base time.Time, min []int, v []int64) {
	for i := range min {
		e.reading(tag, base, time.Duration(min[i])*time.Minute, v[i])
	}
}

func (e *env) total(tag int) (sum int64) {
	e.one(&sum, `SELECT coalesce(sum(delta) FILTER (WHERE status IN (0,1,3)), 0)::bigint FROM energy_1m WHERE tag_id = $1`, tag)
	return sum
}

func (e *env) held(tag int) int {
	return e.count(`SELECT count(*)::int FROM energy_held WHERE tag_id = $1`, tag)
}

func (e *env) open(tag int) int {
	return e.count(`SELECT count(*)::int FROM energy_held_open WHERE tag_id = $1`, tag)
}

// state is everything a run may write, without the time a jump was first held.
func (e *env) state() string {
	var s string
	e.one(&s, `SELECT coalesce((SELECT string_agg(x::text, '|' ORDER BY tag_id, bucket) FROM energy_1m x), '')
	  || '#' || coalesce((SELECT string_agg(row(tag_id, prev_time, cur_time, prev_value, cur_value, delta, span_minutes, status, jump_kwh, limit_kw, tolerance, limit_source)::text,
	    '|' ORDER BY tag_id, prev_time) FROM energy_held h), '')
	  || '#' || coalesce((SELECT string_agg(u::text, '|' ORDER BY tag_id, prev_time) FROM energy_unallocated u), '')
	  || '#' || coalesce((SELECT string_agg(z::text, '|' ORDER BY tag_id, prev_time) FROM energy_zero_stretch z), '')`)
	return s
}

// review reviews the held jump that starts at prev and runs the late-data job, which does the recount.
func (e *env) review(tag int, prev time.Time, decision string, rejected any) {
	e.t.Helper()
	e.exec(`SELECT * FROM ems_energy_review($1,$2,$3,$4,'engineer one','checked on site')`, tag, prev, decision, rejected)
	e.job()
}

func sqlState(err error) string {
	var pe *pgconn.PgError
	if errors.As(err, &pe) {
		return pe.Code
	}
	return ""
}

func TestGuardCounterResetAndBackAddsNoFalseEnergy(t *testing.T) {
	e := guardEnv(t, 0)
	tag := e.unitTag("kwh", "kWh")
	e.seq(tag, guardDay, []int{0, 1, 2}, []int64{1000000, 0, 1000010})
	e.compute(guardDay, guardDay.Add(time.Hour))
	if e.total(tag) != 0 || e.held(tag) != 1 || e.open(tag) != 1 {
		t.Fatalf("total %d, held %d, open %d, rows %s", e.total(tag), e.held(tag), e.open(tag), show(e.rows(tag)))
	}
	var got string
	e.one(&got, `SELECT delta::text || ' ' || limit_kw || ' ' || tolerance || ' ' || limit_source FROM energy_held WHERE tag_id = $1`, tag)
	if got != "1000010 5000 1.5 default" {
		t.Fatalf("held row %q", got)
	}
	var raw int
	e.one(&raw, `SELECT count(*)::int FROM counter_reading WHERE tag_id = $1`, tag)
	if raw != 3 {
		t.Fatalf("raw readings %d", raw)
	}
}

// 554 kW x 60 s x 1.5 = 13.85 kWh. Readings 20 s apart are judged as one minute; 2 minutes allow twice as much.
func TestGuardExactLimitRealTimeAndOneMinuteFloor(t *testing.T) {
	e := guardEnv(t, 554)
	cases := []struct {
		name     string
		from, to time.Duration
		wh       int64
		held     int
	}{
		{"at", 0, time.Minute, 13850, 0},
		{"above", 0, time.Minute, 13851, 1},
		{"at20s", 50 * time.Second, 70 * time.Second, 13850, 0},
		{"above20s", 50 * time.Second, 70 * time.Second, 13851, 1},
		{"at90s", 0, 90 * time.Second, 20775, 0},
		{"above90s", 0, 90 * time.Second, 20776, 1},
	}
	tags := make([]int, len(cases))
	for i, c := range cases {
		tags[i] = e.unitTag(c.name, "Wh")
		e.reading(tags[i], guardDay, c.from, 1000)
		e.reading(tags[i], guardDay, c.to, 1000+c.wh)
	}
	e.compute(guardDay, guardDay.Add(time.Hour))
	for i, c := range cases {
		if h := e.held(tags[i]); h != c.held || (c.held == 0) != (e.total(tags[i]) == c.wh) {
			t.Errorf("%s: held %d total %d", c.name, h, e.total(tags[i]))
		}
	}
}

// The same limit number for kWh, kvarh and kVAh counters, in every prefix (13.85 in one minute at 554 kW). A unit
// that is not energy is not judged.
func TestGuardUnitsAndOtherCounters(t *testing.T) {
	e := guardEnv(t, 554)
	cases := []struct {
		unit string
		jump int64
		held int
	}{
		{"Wh", 13850, 0}, {"Wh", 13851, 1}, {"kWh", 13, 0}, {"kWh", 14, 1}, {"MWh", 1, 1},
		{"VARh", 13850, 0}, {"VARh", 13851, 1}, {"kVARh", 14, 1}, {"MVArh", 1, 1}, {"varh", 13851, 1},
		{"VAh", 13850, 0}, {"VAh", 13851, 1}, {"kVAh", 14, 1}, {"MVAh", 1, 1},
		{"m3", 1000000, 0}, {"", 1000000, 0},
	}
	tags := make([]int, len(cases))
	for i, c := range cases {
		tags[i] = e.unitTag(fmt.Sprintf("c%d", i), c.unit)
		e.seq(tags[i], guardDay, []int{0, 1}, []int64{100, 100 + c.jump})
	}
	e.compute(guardDay, guardDay.Add(time.Hour))
	for i, c := range cases {
		if e.held(tags[i]) != c.held {
			t.Errorf("%d %s: held %d, want %d", c.jump, c.unit, e.held(tags[i]), c.held)
		}
	}
}

// A reactive counter is held, reviewed and recounted like an active one.
func TestGuardReactiveCounterReview(t *testing.T) {
	e := guardEnv(t, 0)
	tag := e.unitTag("kvarh", "VARh")
	e.seq(tag, guardDay, []int{0, 1, 2}, []int64{1000000000, 0, 1000010000})
	e.compute(guardDay, guardDay.Add(time.Hour))
	if e.held(tag) != 1 || e.total(tag) != 0 {
		t.Fatalf("held %d total %d", e.held(tag), e.total(tag))
	}
	// the API's role sees the unit, and whether the recount is still waiting, but cannot change the queue
	e.exec(`SET ROLE ems_app_rw`)
	var unit string
	e.one(&unit, `SELECT jump_unit FROM energy_held_open WHERE tag_id = $1`, tag)
	e.count(`SELECT count(*)::int FROM ems_late_range`)
	e.count(`SELECT count(*)::int FROM ems_recount_log`)
	if _, err := e.conn.Exec(e.ctx, `DELETE FROM ems_late_range`); sqlState(err) != "42501" {
		t.Errorf("the app role may delete from the queue: %v", err)
	}
	e.exec(`RESET ROLE`)
	if unit != "kvarh" {
		t.Errorf("unit %q", unit)
	}
	e.review(tag, guardDay.Add(time.Minute), "reject", guardDay.Add(time.Minute))
	if e.held(tag) != 0 || e.total(tag) != 10000 {
		t.Fatalf("after reject: held %d total %d rows %s", e.held(tag), e.total(tag), show(e.rows(tag)))
	}
}

// The jump is judged before spreading and before the 7-day rule; a counter that did not move is never held.
func TestGuardGapsAndZeroJump(t *testing.T) {
	e := guardEnv(t, 554) // 831 kWh in one hour
	e.spreadOn()
	short, long, longOK, zero := e.unitTag("short", "kWh"), e.unitTag("long", "kWh"), e.unitTag("longok", "kWh"), e.unitTag("zero", "kWh")
	e.seq(short, guardDay, []int{0, 60}, []int64{1000, 1832})
	e.seq(long, guardDay, []int{0, 8 * 1440}, []int64{1000, 9000000})
	e.seq(longOK, guardDay, []int{0, 8 * 1440}, []int64{1000, 2000})
	e.seq(zero, guardDay, []int{0, 60}, []int64{1000, 1000})
	e.compute(guardDay, guardDay.Add(9*24*time.Hour))
	for name, tg := range map[string]int{"1 h gap": short, "8 day gap": long} {
		rows, _, _ := e.unalloc(tg)
		if e.held(tg) != 1 || len(e.rows(tg)) != 0 || rows != 0 {
			t.Errorf("%s: held %d, rows %s, unallocated %d", name, e.held(tg), show(e.rows(tg)), rows)
		}
	}
	if rows, _, _ := e.unalloc(longOK); rows != 1 || e.held(longOK) != 0 {
		t.Errorf("8 day gap within the limit: unallocated %d held %d", rows, e.held(longOK))
	}
	if e.held(zero) != 0 || len(e.rows(zero)) != 1 {
		t.Errorf("zero jump: held %d rows %s", e.held(zero), show(e.rows(zero)))
	}
}

func TestGuardRolloverGlitch(t *testing.T) {
	e := guardEnv(t, 554)
	glitch, real := e.tag("glitch", `{"rollover_modulus":1000000}`), e.tag("real", `{"rollover_modulus":1000000}`)
	e.exec(`UPDATE tag SET unit = 'kWh'`)
	e.seq(glitch, guardDay, []int{0, 1}, []int64{600000, 10})
	e.seq(real, guardDay, []int{0, 1}, []int64{999995, 5})
	e.compute(guardDay, guardDay.Add(time.Hour))
	if e.held(glitch) != 1 || e.total(glitch) != 0 {
		t.Errorf("glitch: held %d total %d", e.held(glitch), e.total(glitch))
	}
	if e.held(real) != 0 || e.total(real) != 10 {
		t.Errorf("real rollover: held %d total %d", e.held(real), e.total(real))
	}
}

// A late reading splits a held pair into two ordinary intervals; a late reading can also turn an ordinary interval
// into a held one, whose rows then go.
func TestGuardLateReading(t *testing.T) {
	e := guardEnv(t, 554)
	e.spreadOn()
	split, bad := e.unitTag("split", "kWh"), e.unitTag("bad", "kWh")
	e.seq(split, guardDay, []int{0, 60}, []int64{1000, 1900})
	e.seq(bad, guardDay, []int{0, 60}, []int64{1000, 1100})
	to := guardDay.Add(2 * time.Hour)
	e.compute(guardDay, to)
	if e.held(split) != 1 || e.held(bad) != 0 || e.total(bad) != 100 {
		t.Fatalf("before: held %d %d total %d", e.held(split), e.held(bad), e.total(bad))
	}
	e.reading(split, guardDay, 10*time.Minute, 1100) // 100 in 10 min, then 800 in 50 min: still above 692.5
	e.compute(guardDay, to)
	if e.held(split) != 1 || e.total(split) != 100 {
		t.Fatalf("one late reading: held %d total %d", e.held(split), e.total(split))
	}
	// an average above the limit cannot be split into parts that are all within it: the excess stays in one part
	e.reading(split, guardDay, 35*time.Minute, 1150)
	e.reading(bad, guardDay, 30*time.Minute, 0)
	e.compute(guardDay, to)
	if e.held(split) != 1 || e.total(split) != 150 {
		t.Errorf("split: held %d total %d", e.held(split), e.total(split))
	}
	if e.held(bad) != 1 || e.total(bad) != 0 {
		t.Errorf("bad: held %d total %d rows %s", e.held(bad), e.total(bad), show(e.rows(bad)))
	}
}

// mixed gives two meters of data with resets, gaps, a held jump, a held gap and a zero stretch.
func mixed(e *env) (a, b int) {
	a, b = e.unitTag("a", "kWh"), e.unitTag("b", "kWh")
	e.seq(a, guardDay, []int{0, 1, 2, 3, 30, 31, 200, 201}, []int64{100, 105, 0, 110, 120, 9000, 9010, 9010})
	e.seq(b, guardDay, []int{0, 1, 5, 6, 90}, []int64{50, 55, 60, 5000, 5000})
	return a, b
}

func TestGuardOneTagEqualsAllTagsRerunAndCompressed(t *testing.T) {
	e := guardEnv(t, 554)
	e.spreadOn()
	a, b := mixed(e)
	to := guardDay.Add(6 * time.Hour)
	e.compute(guardDay, to)
	want := e.state()
	if e.held(a) == 0 || e.held(b) == 0 {
		t.Fatalf("setup: held %d %d", e.held(a), e.held(b))
	}
	var first, again time.Time
	e.one(&first, `SELECT max(held_at) FROM energy_held`)
	e.compute(guardDay, to)
	e.one(&again, `SELECT max(held_at) FROM energy_held`)
	if e.state() != want || !again.Equal(first) {
		t.Fatal("a rerun changed rows")
	}
	e.exec(`DELETE FROM energy_1m`)
	e.exec(`DELETE FROM energy_held`)
	for _, tg := range []int{a, b} {
		e.exec(`SELECT ems_compute_energy_tag($1,$2,$3)`, tg, guardDay, to)
	}
	if e.state() != want {
		t.Fatalf("one tag at a time differs:%s", diff(e.state(), want))
	}
	e.compressAll()
	e.compute(guardDay, to)
	e.compute(guardDay.Add(20*time.Minute), to)
	if e.state() != want {
		t.Fatalf("compressed rerun differs:%s", diff(e.state(), want))
	}
}

// Data with no impossible jump gives the rows of the calculation before the guard.
func TestGuardChangesNothingWithoutImpossibleJump(t *testing.T) {
	e := guardEnv(t, 0)
	e.spreadOn()
	mixed(e) // gaps, a reset, a zero stretch and large but possible jumps under the limit below
	e.exec(`UPDATE energy_guard_limit SET max_kw = 1000000`)
	to := guardDay.Add(6 * time.Hour)
	e.compute(guardDay, to)
	with := e.state()
	e.exec(`UPDATE energy_guard_setting SET effective_from = 'infinity'`)
	e.compute(guardDay, to)
	if e.state() != with || e.count(`SELECT count(*)::int FROM energy_held`) != 0 {
		t.Fatalf("guard on and off differ:\n%s\n%s", with, e.state())
	}
}

func TestGuardNothingJudgedBeforeItStarted(t *testing.T) {
	e := newEnv(t) // the guard starts at the time of the migration, long after guardDay
	tag := e.unitTag("kwh", "kWh")
	e.seq(tag, guardDay, []int{0, 1}, []int64{100, 1000100})
	e.compute(guardDay, guardDay.Add(time.Hour))
	if e.held(tag) != 0 || e.total(tag) != 1000000 {
		t.Fatalf("held %d total %d", e.held(tag), e.total(tag))
	}
}

func TestGuardRejectMiddleReading(t *testing.T) {
	e := guardEnv(t, 0)
	tag := e.unitTag("kwh", "kWh")
	e.seq(tag, guardDay, []int{0, 1, 2}, []int64{1000000, 0, 1000010})
	e.compute(guardDay, guardDay.Add(time.Hour))
	e.review(tag, guardDay.Add(time.Minute), "reject", guardDay.Add(time.Minute))
	if e.total(tag) != 10 || e.held(tag) != 0 {
		t.Fatalf("total %d held %d rows %s", e.total(tag), e.held(tag), show(e.rows(tag)))
	}
	var n int
	e.one(&n, `SELECT count(*)::int FROM counter_reading WHERE tag_id = $1 AND (value = 0 OR value IN (1000000, 1000010))`, tag)
	if n != 3 {
		t.Fatalf("raw readings %d", n)
	}
	want := e.state()
	e.compute(guardDay, guardDay.Add(time.Hour))
	e.compute(guardDay.Add(2*time.Minute), guardDay.Add(time.Hour))
	if e.state() != want {
		t.Fatalf("rerun after the review differs:\n%s\n%s", e.state(), want)
	}
	var log string
	e.one(&log, `SELECT decision || ' ' || reviewed_by || ' ' || note FROM energy_guard_review WHERE tag_id = $1 AND reviewed_at IS NOT NULL AND held_at <= reviewed_at`, tag)
	if log != "reject engineer one checked on site" {
		t.Fatalf("log %q", log)
	}
}

func TestGuardRejectLastReading(t *testing.T) {
	e := guardEnv(t, 554)
	tag := e.unitTag("kwh", "kWh")
	e.seq(tag, guardDay, []int{0, 1, 2}, []int64{1000, 1005, 5000000})
	e.compute(guardDay, guardDay.Add(time.Hour))
	e.review(tag, guardDay.Add(time.Minute), "reject", guardDay.Add(2*time.Minute))
	if e.total(tag) != 5 || e.held(tag) != 0 {
		t.Fatalf("total %d held %d rows %s", e.total(tag), e.held(tag), show(e.rows(tag)))
	}
	e.seq(tag, guardDay, []int{3}, []int64{1012}) // the next reading is judged against the last good one
	e.compute(guardDay, guardDay.Add(time.Hour))
	if e.total(tag) != 12 || e.held(tag) != 0 {
		t.Fatalf("next reading: total %d held %d rows %s", e.total(tag), e.held(tag), show(e.rows(tag)))
	}
}

// Two bad readings in a row: rejecting one leaves a jump to the other, which is held again.
func TestGuardRejectNextToAnotherHeldOne(t *testing.T) {
	e := guardEnv(t, 0)
	tag := e.unitTag("kwh", "kWh")
	at := func(m int) time.Time { return guardDay.Add(time.Duration(m) * time.Minute) }
	e.seq(tag, guardDay, []int{0, 1, 2, 3}, []int64{1000000, 5000000, 9000000, 1000010})
	e.compute(guardDay, at(60))
	if e.held(tag) != 2 {
		t.Fatalf("setup: held %d", e.held(tag))
	}
	e.review(tag, at(0), "reject", at(1))
	var again string
	e.one(&again, `SELECT prev_value::text || ' ' || cur_value FROM energy_held_open WHERE tag_id = $1`, tag)
	if again != "1000000 9000000" || e.total(tag) != 0 || e.held(tag) != 1 {
		t.Fatalf("held again %q, total %d, held %d, rows %s", again, e.total(tag), e.held(tag), show(e.rows(tag)))
	}
	e.review(tag, at(0), "reject", at(2))
	if e.total(tag) != 10 || e.held(tag) != 0 {
		t.Fatalf("total %d held %d rows %s", e.total(tag), e.held(tag), show(e.rows(tag)))
	}
	want := e.state()
	e.compute(guardDay, at(60))
	if e.state() != want {
		t.Fatal("rerun differs")
	}
}

// The rejected reading is the start of a gap that was spread or booked: rows written from it go.
func TestGuardRejectAcrossGapsLeavesNoStaleRows(t *testing.T) {
	e := guardEnv(t, 554)
	e.spreadOn()
	tag := e.unitTag("kwh", "kWh")
	at := func(m int) time.Time { return guardDay.Add(time.Duration(m) * time.Minute) }
	e.seq(tag, guardDay, []int{0, 30, 31}, []int64{1000, 1300, 90000}) // 1300 is booked and spread, the next jump held
	e.compute(guardDay, at(120))
	if e.total(tag) != 300 || e.held(tag) != 1 {
		t.Fatalf("setup: total %d held %d", e.total(tag), e.held(tag))
	}
	e.seq(tag, guardDay, []int{60}, []int64{1500})
	e.compute(guardDay, at(120))
	e.review(tag, at(30), "reject", at(30)) // the reviewer says 1300 was the wrong one
	var again string
	e.one(&again, `SELECT prev_value::text || ' ' || cur_value FROM energy_held_open WHERE tag_id = $1`, tag)
	if again != "1000 90000" || e.total(tag) != 0 {
		t.Fatalf("held again %q total %d rows %s", again, e.total(tag), show(e.rows(tag)))
	}
	e.review(tag, at(0), "reject", at(31))
	if e.total(tag) != 500 || e.held(tag) != 0 {
		t.Fatalf("total %d held %d rows %s", e.total(tag), e.held(tag), show(e.rows(tag)))
	}
}

func TestGuardAcceptAndMeterReplaced(t *testing.T) {
	e := guardEnv(t, 554)
	ok, swap := e.unitTag("ok", "kWh"), e.unitTag("swap", "kWh")
	e.seq(ok, guardDay, []int{0, 1}, []int64{1000, 5000})
	e.seq(swap, guardDay, []int{0, 1}, []int64{1000, 5000})
	e.compute(guardDay, guardDay.Add(time.Hour))
	e.review(ok, guardDay, "accept", nil)
	e.review(swap, guardDay, "meter_replaced", nil)
	if e.total(ok) != 4000 || e.held(ok) != 0 {
		t.Errorf("accept: total %d held %d", e.total(ok), e.held(ok))
	}
	e.compute(guardDay, guardDay.Add(time.Hour))
	if e.total(ok) != 4000 || e.total(swap) != 0 || e.held(swap) != 1 || e.open(swap) != 0 {
		t.Errorf("after rerun: accept %d, replaced total %d held %d open %d", e.total(ok), e.total(swap), e.held(swap), e.open(swap))
	}
}

func TestGuardReviewRefusals(t *testing.T) {
	e := guardEnv(t, 554)
	tag := e.unitTag("kwh", "kWh")
	e.seq(tag, guardDay, []int{0, 1}, []int64{1000, 5000})
	e.compute(guardDay, guardDay.Add(time.Hour))
	call := func(prev time.Time, decision string, rejected any, by, note string) string {
		_, err := e.conn.Exec(e.ctx, `SELECT * FROM ems_energy_review($1,$2,$3,$4,$5,$6)`, tag, prev, decision, rejected, by, note)
		return sqlState(err)
	}
	for _, c := range []struct{ name, got, want string }{
		{"no such jump", call(guardDay.Add(time.Minute), "accept", nil, "a", "n"), "P0002"},
		{"unknown decision", call(guardDay, "maybe", nil, "a", "n"), "22023"},
		{"reject, no time", call(guardDay, "reject", nil, "a", "n"), "22023"},
		{"reject, other time", call(guardDay, "reject", guardDay.Add(time.Hour), "a", "n"), "22023"},
		{"accept with a time", call(guardDay, "accept", guardDay, "a", "n"), "22023"},
		{"no name", call(guardDay, "accept", nil, " ", "n"), "23514"},
		{"no note", call(guardDay, "accept", nil, "a", ""), "23514"},
		{"first review", call(guardDay, "accept", nil, "a", "n"), ""},
		{"second review", call(guardDay, "accept", nil, "b", "n"), "23505"},
	} {
		if c.got != c.want {
			t.Errorf("%s: %q, want %q", c.name, c.got, c.want)
		}
	}
	for _, q := range []string{`DELETE FROM energy_guard_review`, `UPDATE energy_guard_review SET note = 'x'`, `TRUNCATE energy_guard_review`} {
		if _, err := e.conn.Exec(e.ctx, q); err == nil {
			t.Errorf("%s was allowed", q)
		}
	}
}

func (e *env) limitNow() string {
	var s string
	e.one(&s, `SELECT round(max_kw, 3)::text || ' ' || tolerance || ' ' || source FROM energy_guard_limit
	 WHERE device_id = 'd1' ORDER BY effective_from DESC LIMIT 1`)
	return s
}

// The API's role writes the settings; the limit history follows, and a change counts from the moment it is saved.
func TestGuardLimitFromSettings(t *testing.T) {
	e := guardEnv(t, 0)
	check := func(want string) {
		t.Helper()
		if got := e.limitNow(); got != want {
			t.Fatalf("limit %q, want %q", got, want)
		}
	}
	set := func(key, v string) {
		e.exec(`SET ROLE ems_app_rw`)
		e.exec(`INSERT INTO app.device_setting(device_id,key,value) VALUES ('d1',$1,jsonb_build_object('v',$2::numeric))
		        ON CONFLICT (device_id,key) DO UPDATE SET value = EXCLUDED.value`, key, v)
		e.exec(`RESET ROLE`)
	}
	check("5000.000 1.5 default")
	set("nominal_voltage_v", "400") // may be line to neutral: never used
	set("ct_primary_a", "800")
	check("5000.000 1.5 default")
	set("line_voltage_v", "400")
	check("554.256 1.5 derived")
	set("max_kw", "600")
	check("600.000 1.5 entered")
	e.exec(`INSERT INTO app.site_setting(site_id,key,value) VALUES ('s1','energy_guard_tolerance','{"v": 2}')`)
	check("600.000 2 entered")
	e.exec(`DELETE FROM app.device_setting WHERE key = 'max_kw'`)
	check("554.256 2 derived")
	e.exec(`DELETE FROM app.site_setting`)
	e.exec(`DELETE FROM app.device_setting`)
	check("5000.000 1.5 default")
	e.exec(`DELETE FROM device WHERE id = 'd1'`) // no tags: the history goes with the meter
}

func TestGuardLaterChangeDoesNotJudgeAgain(t *testing.T) {
	e := guardEnv(t, 554)
	tag := e.unitTag("kwh", "kWh")
	old := time.Now().Add(-3 * time.Hour).Truncate(time.Minute)
	e.seq(tag, old, []int{0, 1}, []int64{1000, 1100}) // 100 kWh in a minute: held at 554 kW
	e.seq(tag, old, []int{2, 3}, []int64{1105, 1115}) // fine
	e.compute(old, old.Add(time.Hour))
	e.exec(`INSERT INTO app.device_setting(device_id,key,value) VALUES ('d1','max_kw','{"v": 100000}')`)
	e.compute(old, old.Add(time.Hour))
	if e.held(tag) != 1 || e.open(tag) != 1 || e.total(tag) != 15 {
		t.Fatalf("raised limit: held %d open %d total %d", e.held(tag), e.open(tag), e.total(tag))
	}
	e.exec(`UPDATE app.device_setting SET value = '{"v": 1}' WHERE key = 'max_kw'`)
	e.compute(old, old.Add(time.Hour))
	if e.held(tag) != 1 || e.total(tag) != 15 {
		t.Fatalf("lowered limit judged old readings again: held %d total %d", e.held(tag), e.total(tag))
	}
	later := time.Now().Add(time.Hour).Truncate(time.Minute)
	e.seq(tag, later, []int{0, 1}, []int64{1200, 1210}) // after the save: the new limit applies
	e.compute(later.Add(-30*time.Minute), later.Add(time.Hour))
	if e.held(tag) != 3 { // the jump into the new readings and the one between them
		t.Fatalf("new limit: held %d", e.held(tag))
	}
}

// The same for the site tolerance (answer 41): a recount judges each interval with the tolerance of its own time.
func TestGuardLaterToleranceDoesNotJudgeAgain(t *testing.T) {
	e := guardEnv(t, 554) // 1.5: a minute allows 13.85 kWh, at 3 it allows 27.7
	tag := e.unitTag("kwh", "kWh")
	old := time.Now().Add(-3 * time.Hour).Truncate(time.Minute)
	e.seq(tag, old, []int{0, 1}, []int64{1000, 1020}) // 20 kWh: held at 1.5
	e.compute(old, old.Add(time.Hour))
	e.exec(`INSERT INTO app.site_setting(site_id,key,value) VALUES ('s1','energy_guard_tolerance','{"v": 3}')`)
	e.compute(old, old.Add(time.Hour))
	if e.held(tag) != 1 || e.total(tag) != 0 {
		t.Fatalf("raised tolerance judged old readings again: held %d total %d", e.held(tag), e.total(tag))
	}
	later := time.Now().Add(time.Hour).Truncate(time.Minute)
	e.seq(tag, later, []int{0, 1}, []int64{1040, 1060}) // 20 kWh in a minute, after the save: counted
	e.compute(later.Add(-30*time.Minute), later.Add(time.Hour))
	if e.open(tag) != 1 { // only the old one: the slow jump into the new readings is under both limits
		t.Fatalf("new tolerance: open %d", e.open(tag))
	}
	e.exec(`UPDATE app.site_setting SET value = '{"v": 1}' WHERE key = 'energy_guard_tolerance'`)
	e.compute(later.Add(-30*time.Minute), later.Add(time.Hour))
	if e.open(tag) != 1 {
		t.Fatalf("lowered tolerance judged old readings again: open %d", e.open(tag))
	}
}

func TestGuardMigrationDownUp(t *testing.T) {
	e := guardEnv(t, 0)
	tag := e.unitTag("kwh", "kWh")
	e.seq(tag, guardDay, []int{0, 1, 2}, []int64{1000000, 0, 1000010})
	e.compute(guardDay, guardDay.Add(time.Hour))
	e.review(tag, guardDay.Add(time.Minute), "reject", guardDay.Add(time.Minute))
	e.exec(`INSERT INTO app.device_setting(device_id,key,value) VALUES ('d1','max_kw','{"v": 554}')`)
	dir, err := pgtest.FindMigrationsDir()
	if err != nil {
		t.Fatal(err)
	}
	run := func(name string) {
		t.Helper()
		sql, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		e.exec(string(sql))
	}
	run("0029_energy_guard.down.sql")
	e.compute(guardDay, guardDay.Add(time.Hour))
	if e.total(tag) != 1000010 {
		t.Fatalf("after down: total %d", e.total(tag))
	}
	if n := e.count(`SELECT count(*)::int FROM energy_guard_review`); n != 1 {
		t.Fatalf("reviews lost: %d", n)
	}
	run("0029_energy_guard.up.sql")
	e.exec(`UPDATE energy_guard_setting SET effective_from = '-infinity'`)
	e.compute(guardDay, guardDay.Add(time.Hour))
	if e.total(tag) != 10 || e.held(tag) != 0 {
		t.Fatalf("after up: total %d held %d", e.total(tag), e.held(tag))
	}
}

// diff lists the parts of two states that are only in one of them.
func diff(got, want string) (out string) {
	cut := func(s string) map[string]bool {
		m := map[string]bool{}
		for _, p := range strings.FieldsFunc(s, func(r rune) bool { return r == '|' || r == '#' }) {
			m[p] = true
		}
		return m
	}
	g, w := cut(got), cut(want)
	for p := range g {
		if !w[p] {
			out += "\n+ " + p
		}
	}
	for p := range w {
		if !g[p] {
			out += "\n- " + p
		}
	}
	return out
}

// The read-only check run before the upgrade lists every stored jump above the limit, not one line per meter.
func TestGuardPrecheckListsEveryJumpAndChangesNothing(t *testing.T) {
	e := newEnv(t) // readings before the guard started: booked as before
	kwh, kvarh := e.unitTag("kwh", "kWh"), e.unitTag("kvarh", "VARh")
	e.seq(kwh, guardDay, []int{0, 1, 2, 3}, []int64{100, 1000100, 1000101, 3000101})
	e.seq(kvarh, guardDay, []int{0, 1}, []int64{0, 900000000})
	e.compute(guardDay, guardDay.Add(time.Hour))
	before := e.state()
	var got string
	e.exec(e.precheck())
	e.one(&got, `SELECT string_agg(tag_key || ' ' || jump || ' ' || unit, ', ' ORDER BY tag_key, prev_time) FROM ems_precheck_jumps`)
	if got != "kvarh 900000.0 kvarh, kwh 1000000.0 kWh, kwh 2000000.0 kWh" {
		t.Fatalf("listed %q", got)
	}
	if e.state() != before {
		t.Fatal("the check changed data")
	}
}

// Saves that overlap in time: the limit ends as the settings say, and a later save is never hidden by an earlier
// transaction. A save does not lock the meter's row, so the collector's config sync goes on.
func TestGuardSavesAtTheSameTime(t *testing.T) {
	e := guardEnv(t, 0)
	connect := func() *pgx.Conn {
		c, err := pgx.Connect(e.ctx, e.conn.Config().ConnString())
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = c.Close(context.Background()) })
		return c
	}
	a, b := connect(), connect()
	do := func(c *pgx.Conn, sql string) {
		t.Helper()
		if _, err := c.Exec(e.ctx, sql); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	set := func(key, v string) string {
		return `INSERT INTO app.device_setting(device_id,key,value) VALUES ('d1','` + key + `','{"v": ` + v + `}')
		        ON CONFLICT (device_id,key) DO UPDATE SET value = EXCLUDED.value`
	}
	check := func(what, want string) {
		t.Helper()
		if got := e.limitNow(); got != want {
			t.Fatalf("%s: limit %q, want %q", what, got, want)
		}
	}
	// two keys of one meter, neither transaction sees the other's row until it commits, commits together
	for i := 0; i < 10; i++ {
		e.exec(`DELETE FROM app.device_setting`)
		do(a, `BEGIN`)
		do(b, `BEGIN`)
		do(a, set("ct_primary_a", "800"))
		do(b, set("line_voltage_v", "400"))
		var wg sync.WaitGroup
		for _, c := range []*pgx.Conn{a, b} {
			wg.Add(1)
			go func() {
				defer wg.Done()
				if _, err := c.Exec(e.ctx, `COMMIT`); err != nil {
					t.Error(err)
				}
			}()
		}
		wg.Wait()
		check("ct and voltage together", "554.256 1.5 derived")
	}
	// the transaction that started first saves last
	do(a, `BEGIN`)
	do(a, `SELECT 1`)
	do(b, set("max_kw", "700"))
	do(a, set("max_kw", "800"))
	do(a, `COMMIT`)
	check("older transaction saves last", "800.000 1.5 entered")
	// the site tolerance and a meter setting at once
	do(a, `BEGIN`)
	do(b, `BEGIN`)
	do(a, `INSERT INTO app.site_setting(site_id,key,value) VALUES ('s1','energy_guard_tolerance','{"v": 2}')`)
	do(b, set("max_kw", "900"))
	do(a, `COMMIT`)
	do(b, `COMMIT`)
	check("tolerance and max_kw", "900.000 2 entered")
	// an open save holds no lock on the meter: the config sync can update it
	do(a, `BEGIN`)
	do(a, set("max_kw", "950"))
	do(b, `SET lock_timeout = '2s'`)
	do(b, `UPDATE device SET name = 'D1 synced' WHERE id = 'd1'`)
	do(a, `COMMIT`)
	check("after sync", "950.000 2 entered")
	if n := e.count(`SELECT count(*)::int FROM (SELECT 1 FROM energy_guard_limit WHERE effective_from > now() + interval '1 minute') x`); n != 0 {
		t.Fatalf("%d rows in the future", n)
	}
}
