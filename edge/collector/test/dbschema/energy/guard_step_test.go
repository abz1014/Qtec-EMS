// Tests for db/migrations/0034 (plan item C-1): the Max kW guard never holds a jump of one register step of a
// whole-number counter. 0034 needs 0033, which renamed the unit check it replaces.
package energy_test

import (
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

const stepDown, stepUp = "0034_counter_step_guard.down.sql", "0034_counter_step_guard.up.sql"

// stepTag is a counter as the collector writes it: the stored unit, and the register type and factor in meta.
func (e *env) stepTag(key, unit, meta string) int {
	id := e.unitTag(key, unit)
	e.exec(`UPDATE tag SET meta = $2::jsonb WHERE id = $1`, id, meta)
	return id
}

const (
	kWhMeter = `{"type": "int64", "counter_factor": "1000"}`
	mWhMeter = `{"type": "int64", "counter_factor": "1000000"}`
	whMeter  = `{"type": "int64"}`
)

// 20 kW on a meter counting whole kWh: one 1,000 Wh step every 3 minutes for 10 hours. Max kW 30 allows 750 Wh a
// minute.
func (e *env) twentyKW(tag int) {
	e.exec(`INSERT INTO counter_reading(time,tag_id,value,quality)
	  SELECT $1::timestamptz + m * interval '1 minute', $2, 1000000 + 1000 * (m / 3), 0 FROM generate_series(0, 600) m`,
		guardDay, tag)
}

func (e *env) computeDay() { e.compute(guardDay, guardDay.Add(12*time.Hour)) }

func (e *env) check(what string, tag int, total int64, held int) {
	e.t.Helper()
	if e.total(tag) != total || e.held(tag) != held {
		e.t.Errorf("%s: total %d held %d, want %d and %d", what, e.total(tag), e.held(tag), total, held)
	}
}

func TestStepWholeKWhMeterIsCounted(t *testing.T) {
	old := guardEnv(t, 30)
	old.exec(old.migrationSQL(stepDown))
	tag := old.stepTag("kwh", "Wh", kWhMeter)
	old.twentyKW(tag)
	old.computeDay()
	old.check("before 0034", tag, 0, 200)

	e := guardEnv(t, 30)
	tag = e.stepTag("kwh", "Wh", kWhMeter)
	e.twentyKW(tag)
	e.computeDay()
	e.check("after 0034", tag, 200000, 0)
	// a restart, or any recount of the same readings, changes nothing
	before := e.state()
	e.computeDay()
	if e.state() != before {
		t.Error("a second run changed the result")
	}
	// a real jump of 500 kWh on the same meter is still held
	e.reading(tag, guardDay, 601*time.Minute, 1200000+500000)
	e.computeDay()
	e.check("500 kWh", tag, 200000, 1)
}

// One step exactly is counted, 1 Wh more is judged; only whole-number registers have a step.
func TestStepSizeByRegister(t *testing.T) {
	e := guardEnv(t, 30) // 750 Wh a minute
	cases := []struct {
		name, unit, meta string
		jump             int64
		held             int
	}{
		{"kWh register, one step", "Wh", kWhMeter, 1000, 0},
		{"kWh register, one step and 1 Wh", "Wh", kWhMeter, 1001, 1},
		{"kWh register, two steps", "Wh", kWhMeter, 2000, 1},
		{"MWh register, one step", "Wh", mWhMeter, 1000000, 0},
		{"MWh register, one step and 1 Wh", "Wh", mWhMeter, 1000001, 1},
		{"10 kWh in int32", "VARh", `{"type": "int32", "counter_factor": "10000"}`, 10000, 0},
		{"1000.5 Wh a count rounds up to 1001", "Wh", `{"type": "uint16", "counter_factor": "1000.5"}`, 1001, 0},
		{"1000.5 Wh a count, one more", "Wh", `{"type": "uint16", "counter_factor": "1000.5"}`, 1002, 1},
		{"kWh in uint32, one step", "Wh", `{"type": "uint32", "counter_factor": "1000"}`, 1000, 0},
		{"Wh register, fine counter", "Wh", whMeter, 750, 0},
		{"Wh register, fine counter above the limit", "Wh", whMeter, 751, 1},
		{"saved in kWh before whole Wh", "kWh", whMeter, 1, 0},
		{"saved in kWh before whole Wh, two", "kWh", whMeter, 2, 1},
		{"float kWh register", "Wh", `{"type": "float32", "counter_factor": "1000"}`, 1000, 1},
		{"float MWh register", "Wh", `{"type": "float32", "counter_factor": "1000000"}`, 1000000, 1},
		{"no register type", "Wh", `{"counter_factor": "1000"}`, 1000, 1},
		{"a hand-set step is not read", "Wh", `{"type": "int64", "counter_step": 1000}`, 1000, 1},
	}
	tags := make([]int, len(cases))
	for i, c := range cases {
		tags[i] = e.stepTag(fmt.Sprintf("c%d", i), c.unit, c.meta)
		e.seq(tags[i], guardDay, []int{0, 1}, []int64{100, 100 + c.jump})
	}
	e.computeDay()
	for i, c := range cases {
		e.check(c.name, tags[i], c.jump*int64(1-c.held), c.held)
	}
}

// With no Max kW the limit is 5,000 kW x 1.5 = 125 kWh a minute: a whole-MWh meter's step is above it.
func TestStepWithNoMaxKW(t *testing.T) {
	e := guardEnv(t, 0)
	one, two := e.stepTag("one", "Wh", mWhMeter), e.stepTag("two", "Wh", mWhMeter)
	e.seq(one, guardDay, []int{0, 1}, []int64{0, 1000000})
	e.seq(two, guardDay, []int{0, 1}, []int64{0, 2000000})
	e.computeDay()
	e.check("one step", one, 1000000, 0)
	e.check("two steps", two, 0, 1)
}

// A counter that starts again at 0 books nothing for the reset, then counts its steps again.
func TestStepCounterStartsAgainAtZero(t *testing.T) {
	e := guardEnv(t, 30)
	tag := e.stepTag("kwh", "Wh", kWhMeter)
	e.seq(tag, guardDay, []int{0, 1, 2, 3, 4}, []int64{5000000, 5001000, 0, 1000, 500000})
	e.computeDay()
	e.check("reset", tag, 2000, 1)
}

// Readings buffered during an outage arrive late, with their own times: every step is counted by the late-data job.
func TestStepBufferedReadingsAfterOutage(t *testing.T) {
	e := guardEnv(t, 30)
	tag := e.stepTag("kwh", "Wh", kWhMeter)
	base := lateBase()
	e.seq(tag, base, []int{0, 1}, []int64{1000, 1000})
	e.compute(base, base.Add(time.Hour))
	for m := 2; m <= 60; m++ {
		e.reading(tag, base, time.Duration(m)*time.Minute, 1000+1000*int64(m/3))
	}
	e.job()
	e.check("buffered", tag, 20000, 0)
}

// The step follows the tag: after it changes, new steps are judged by the new size and listed jumps stay listed.
func TestStepThatChanges(t *testing.T) {
	e := guardEnv(t, 30)
	tag := e.stepTag("kwh", "Wh", kWhMeter)
	e.seq(tag, guardDay, []int{0, 1, 2}, []int64{0, 1000, 11000}) // one step, then ten
	e.computeDay()
	e.check("old step", tag, 1000, 1)
	e.exec(`UPDATE tag SET meta = $2::jsonb WHERE id = $1`, tag, `{"type": "int64", "counter_factor": "10000"}`)
	e.reading(tag, guardDay, 3*time.Minute, 21000) // one step of the new size
	e.computeDay()
	e.check("new step", tag, 11000, 1)
}

// A jump that is on the held list when 0034 arrives stays there, through every kind of recount.
func TestStepListedJumpsStayListed(t *testing.T) {
	e := guardEnv(t, 30)
	e.exec(e.migrationSQL(stepDown))
	tag := e.stepTag("kwh", "Wh", kWhMeter)
	base := lateBase()
	e.seq(tag, base, []int{0, 1}, []int64{1000, 2000})
	e.compute(base, base.Add(time.Hour))
	e.check("before", tag, 0, 1)
	state := e.state()
	e.exec(e.migrationSQL(stepUp))
	e.compute(base, base.Add(time.Hour))
	if e.state() != state {
		t.Error("the recount changed a figure")
	}
	e.reading(tag, base, 2*time.Minute, 3000) // late: the job recounts the meter's day
	e.job()
	e.check("late job", tag, 1000, 1)
	e.review(tag, base, "accept", nil)
	e.check("accepted", tag, 2000, 0)
}

// The list matches a jump by both its reading times. A late reading that moves the end makes it a new jump, which gets
// the allowance: 1,000 Wh in 70 s is above the 875 Wh that 30 kW allows.
func TestStepLateReadingMakesANewJump(t *testing.T) {
	e := guardEnv(t, 30)
	e.exec(e.migrationSQL(stepDown))
	tag := e.stepTag("kwh", "Wh", kWhMeter)
	e.seq(tag, guardDay, []int{8, 9}, []int64{1000000, 1001000})
	e.computeDay()
	e.check("before 0034", tag, 0, 1)
	e.exec(e.migrationSQL(stepUp))
	e.computeDay()
	e.check("same times", tag, 0, 1)
	e.reading(tag, guardDay, 9*time.Minute+10*time.Second, 1001000)
	e.computeDay()
	e.check("new end time", tag, 1000, 0)
}

// Down writes nothing; a recount after it holds what the step rule had counted, and that stays listed after up.
func TestStepUpDownUpOnFilledDatabase(t *testing.T) {
	e := guardEnv(t, 30)
	const meters = 20
	for i := 0; i < meters; i++ {
		e.twentyKW(e.stepTag(fmt.Sprintf("m%d", i), "Wh", kWhMeter))
	}
	e.computeDay()
	sum := func() (kwh int, held int) {
		e.one(&kwh, `SELECT (coalesce(sum(delta), 0) / 1000)::int FROM energy_1m`)
		return kwh, e.count(`SELECT count(*)::int FROM energy_held`)
	}
	want := func(what string, kwh, held int) {
		t.Helper()
		if k, h := sum(); k != kwh || h != held {
			t.Errorf("%s: %d kWh, %d held, want %d and %d", what, k, h, kwh, held)
		}
	}
	want("filled", meters*200, 0)
	for _, f := range []string{stepDown, stepUp, stepDown, stepUp} {
		state, t0 := e.state(), time.Now()
		e.exec(e.migrationSQL(f))
		t.Logf("%s: %v", f, time.Since(t0).Round(time.Millisecond))
		if e.state() != state {
			t.Errorf("%s changed rows", f)
		}
	}
	want("after down and up", meters*200, 0)

	e.exec(e.migrationSQL(stepDown))
	if n := e.count(`SELECT count(*)::int FROM pg_proc WHERE proname IN ('ems_counter_step', 'ems_guard_holds')`); n != 0 {
		t.Errorf("down left %d functions", n)
	}
	e.computeDay()
	want("recounted after down", 0, meters*200)
	e.exec(e.migrationSQL(stepUp))
	e.computeDay()
	want("after up again", 0, meters*200)
}

// The unit correction's check and the energy function use one rule, so a listed one-step jump that a reviewer marked
// "meter replaced" is accepted by the check and stays held after the correction.
func TestStepUnitCorrectionAgreesWithTheGuard(t *testing.T) {
	e := guardEnv(t, 30)
	for _, fn := range []string{"ems_compute_energy_tag", "ems_check_counter_unit_0030"} {
		if e.count(`SELECT count(*)::int FROM pg_proc WHERE proname = $1 AND prosrc LIKE '%ems_guard_holds(%'`, fn) != 1 {
			t.Errorf("%s does not use ems_guard_holds", fn)
		}
	}
	e.exec(e.migrationSQL(stepDown))
	tag := e.stepTag("kwh", "kWh", `{"type": "int64"}`)
	base := lateBase()
	e.seq(tag, base, []int{0, 1, 2}, []int64{100, 101, 101})
	e.compute(base, base.Add(time.Hour))
	e.exec(e.migrationSQL(stepUp))
	e.review(tag, base, "meter_replaced", nil)
	e.check("replaced", tag, 0, 1)
	e.exec(`UPDATE tag SET meta = meta || '{"pending_unit": "Wh", "pending_factor": "1000"}' WHERE id = $1`, tag)
	e.exec(`SELECT ems_check_counter_unit($1, 1000)`, tag)
	e.exec(`SELECT ems_correct_counter_unit($1, 1000, 'saved in kWh', 'engineer one')`, tag)
	e.compute(base, base.Add(time.Hour))
	e.check("corrected", tag, 0, 1)
}

// The read-only precheck script leaves one-step jumps out, as the guard does.
func TestStepPrecheck(t *testing.T) {
	e := guardEnv(t, 30)
	e.exec(`INSERT INTO app.device_setting(device_id,key,value) VALUES ('d1','max_kw','{"v": 30}')`)
	e.exec(`UPDATE energy_guard_setting SET effective_from = 'infinity'`) // count everything, as before the upgrade
	for i, c := range []struct {
		meta string
		jump int64
	}{
		{kWhMeter, 1000}, {kWhMeter, 1001}, {mWhMeter, 1000000}, {whMeter, 751},
		{`{"type": "float32", "counter_factor": "1000"}`, 1000}, {`{"counter_factor": "1000"}`, 1000},
	} {
		e.seq(e.stepTag(fmt.Sprintf("c%d", i), "Wh", c.meta), guardDay, []int{0, 1}, []int64{100, 100 + c.jump})
	}
	e.computeDay()
	e.exec(e.precheck())
	var got string
	e.one(&got, `SELECT coalesce(string_agg(tag_key, ',' ORDER BY tag_key), '') FROM ems_precheck_jumps`)
	if got != "c1,c3,c4,c5" {
		t.Errorf("listed %q, want c1,c3,c4,c5", got)
	}
}

// A unit correction is refused while late readings of a shift wait (0033), before 0034, with it and after its down.
// 0034 leaves the owner and the grants of both checks as they were.
func TestStepKeepsTheShiftWaitRefusal(t *testing.T) {
	e := guardEnv(t, 30)
	tag := e.stepTag("kwh", "kWh", `{"type": "int64", "pending_unit": "Wh", "pending_factor": "1000"}`)
	e.exec(`INSERT INTO ems_shift_late (tag_id, t_from, t_to) VALUES ($1, now() - interval '3 hours', now() - interval '2 hours')`, tag)
	rights := func() (s string) {
		e.one(&s, `SELECT string_agg(concat_ws(' ', proname, proowner::regrole, proacl), '; ' ORDER BY proname)
		             FROM pg_proc WHERE proname IN ('ems_check_counter_unit', 'ems_check_counter_unit_0030')`)
		return s
	}
	refused := func(what string) {
		t.Helper()
		_, err := e.conn.Exec(e.ctx, `SELECT ems_check_counter_unit($1, 1000)`, tag)
		if sqlState(err) != "55000" || !strings.Contains(err.Error(), "once the shift of the late readings has ended") {
			t.Errorf("%s: %v", what, err)
		}
	}
	e.exec(e.migrationSQL(stepDown))
	before := rights()
	refused("before 0034")
	for _, f := range []string{stepUp, stepDown} {
		e.exec(e.migrationSQL(f))
		refused("after " + f)
		if got := rights(); got != before {
			t.Errorf("after %s: owner or grants %q, were %q", f, got, before)
		}
	}
}

// Without 0033 neither file of 0034 changes anything.
func TestStepNeedsMigration0033(t *testing.T) {
	e := newEnv(t)
	pgtest.DownFrom(e.ctx, t, e.conn, 33)
	for _, f := range []string{stepUp, stepDown} {
		_, err := e.conn.Exec(e.ctx, e.migrationSQL(f))
		if err == nil || !strings.Contains(err.Error(), "migration 0033 (shift-end recount) is not applied") {
			t.Errorf("%s: %v", f, err)
		}
	}
	if n := e.count(`SELECT count(*)::int FROM pg_proc WHERE proname IN
	  ('ems_counter_step', 'ems_guard_holds', 'ems_check_counter_unit_0030')`); n != 0 {
		t.Errorf("%d functions created", n)
	}
}

// The shift-end recount (0033) judges late readings by the same rule: their steps are counted, and a jump that was
// held already stays on the list.
func TestStepShiftRecount(t *testing.T) {
	e := guardEnv(t, 30)
	tag := e.stepTag("kwh", "Wh", kWhMeter)
	from := e.recentShift().Add(-4 * time.Hour)
	e.exec(e.migrationSQL(stepDown))
	e.seq(tag, from, []int{0, 10, 11}, []int64{1000000, 1000000, 1001000})
	e.compute(from, from.Add(time.Hour))
	e.check("before 0034", tag, 0, 1)
	e.exec(e.migrationSQL(stepUp))
	e.exec(`DELETE FROM ems_shift_late`)
	e.exec(`INSERT INTO counter_reading(time,tag_id,value,quality)
	  SELECT $1::timestamptz + m * interval '1 minute', $2, v, 0
	    FROM (VALUES (5, 1000000), (20, 1001000), (21, 1002000)) x(m, v)`, from, tag)
	e.shiftRun(time.Now())
	if n := e.count(`SELECT count(*)::int FROM ems_shift_late`); n != 0 {
		t.Fatalf("%d notes left", n)
	}
	e.check("after the shift recount", tag, 1000, 1)
}

// Time of the 5-minute job's 2-hour window over 200 meters, with and without 0034. Run with EMS_BENCH=1.
func TestStepGuardCost(t *testing.T) {
	if os.Getenv("EMS_BENCH") == "" {
		t.Skip("set EMS_BENCH=1 to measure")
	}
	for _, m := range []struct {
		name, meta string
		perMinute  int // Wh
	}{{"fine counters", whMeter, 300}, {"whole-kWh counters", kWhMeter, 0}} {
		for _, without := range []bool{true, false} {
			e := guardEnv(t, 30)
			if without {
				e.exec(e.migrationSQL(stepDown))
			}
			for i := 0; i < 200; i++ {
				tag := e.stepTag(fmt.Sprintf("m%d", i), "Wh", m.meta)
				e.exec(`INSERT INTO counter_reading(time,tag_id,value,quality)
				  SELECT $1::timestamptz + m * interval '1 minute', $2,
				         1000000 + CASE WHEN $3::int > 0 THEN $3::int * m ELSE 1000 * (m / 3) END, 0
				    FROM generate_series(0, 119) m`, guardDay, tag, m.perMinute)
			}
			var runs []time.Duration
			for k := 0; k < 6; k++ {
				t0 := time.Now()
				e.compute(guardDay, guardDay.Add(2*time.Hour))
				runs = append(runs, time.Since(t0).Round(time.Millisecond))
			}
			t.Logf("%s, without 0034 %v: %v, held %d", m.name, without, runs,
				e.count(`SELECT count(*)::int FROM energy_held`))
		}
	}
}
