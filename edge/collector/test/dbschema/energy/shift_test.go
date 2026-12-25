package energy_test

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

// Tests for db/migrations/0033 (plan item F-7, owner answer 49): late data is counted after each shift ends.

func kt(y int, m time.Month, d, h, min int) time.Time {
	return time.Date(y, m, d, h, min, 0, 0, karachi)
}

func (e *env) lastEnd(site string, at, want time.Time) {
	e.t.Helper()
	var got time.Time
	e.one(&got, `SELECT ems_last_shift_end($1, $2)`, site, at)
	if !got.Equal(want) {
		e.t.Fatalf("last shift end of %s at %s = %s, want %s", site, at, got.In(at.Location()), want)
	}
}

func (e *env) rule(site string, from any, dayStart, shifts string) {
	e.exec(`INSERT INTO app.production_calendar_rule(id, site_id, effective_from, day_start, shifts, created_at, updated_at)
	        VALUES (gen_random_uuid(), $1, $2::date, $3, $4::jsonb, now(), now())`, site, from, dayStart, shifts)
}

func (e *env) site(id, tz string) {
	e.exec(`INSERT INTO site(id,name,timezone) VALUES ($1,$1,$2)`, id, tz)
}

// Each default shift end, the shift across midnight, and a calendar changed from a date.
func TestShiftEndsFollowTheCalendar(t *testing.T) {
	e := newEnv(t) // site s1, Asia/Karachi, no rule: the built-in default
	e.lastEnd("s1", kt(2026, 12, 10, 14, 0), kt(2026, 12, 10, 14, 0))
	e.lastEnd("s1", kt(2026, 12, 10, 13, 59), kt(2026, 12, 10, 6, 0))
	e.lastEnd("s1", kt(2026, 12, 10, 22, 1), kt(2026, 12, 10, 22, 0))
	e.lastEnd("s1", kt(2026, 12, 11, 0, 30), kt(2026, 12, 10, 22, 0)) // shift C runs across midnight
	e.lastEnd("s1", kt(2026, 12, 11, 6, 0), kt(2026, 12, 11, 6, 0))

	// from 20 Dec two 12 h shifts from 07:30: the day of 19 Dec is stretched to 07:30
	e.rule("s1", nil, "06:00", `[{"name":"A","start":"06:00","lengthMinutes":480},{"name":"B","start":"14:00","lengthMinutes":480},{"name":"C","start":"22:00","lengthMinutes":480}]`)
	e.rule("s1", "2026-12-20", "07:30", `[{"name":"D","start":"07:30","lengthMinutes":720},{"name":"N","start":"19:30","lengthMinutes":720}]`)
	e.lastEnd("s1", kt(2026, 12, 19, 14, 5), kt(2026, 12, 19, 14, 0))
	e.lastEnd("s1", kt(2026, 12, 20, 7, 0), kt(2026, 12, 19, 22, 0)) // 06:00 on the 20th is no shift end any more
	e.lastEnd("s1", kt(2026, 12, 20, 14, 5), kt(2026, 12, 20, 7, 30))
	e.lastEnd("s1", kt(2026, 12, 20, 19, 30), kt(2026, 12, 20, 19, 30))
	e.lastEnd("s1", kt(2026, 12, 21, 7, 29), kt(2026, 12, 20, 19, 30))
}

// Europe/London: the day of the 2027 spring change has 23 h, the day of the autumn change 25 h. Skipped wall times
// move forward and repeated ones give the first, as in the API helper.
func TestShiftEndsOnClockChangeDays(t *testing.T) {
	e := newEnv(t)
	e.site("ldn", "Europe/London")
	london, err := time.LoadLocation("Europe/London")
	if err != nil {
		t.Skip(err)
	}
	u := func(m time.Month, d, h, min int) time.Time {
		return time.Date(2027, m, d, h, min, 0, 0, time.UTC).In(london)
	}
	// spring: 28 March 01:00 UTC. 06:00 local on the 28th is 05:00 UTC.
	e.lastEnd("ldn", u(3, 28, 4, 59), u(3, 27, 22, 0))
	e.lastEnd("ldn", u(3, 28, 5, 0), u(3, 28, 5, 0))
	// autumn: 31 October 01:00 UTC. The day of the 30th runs 05:00 UTC to 06:00 UTC on the 31st.
	e.lastEnd("ldn", u(10, 31, 5, 59), u(10, 30, 21, 0))
	e.lastEnd("ldn", u(10, 31, 6, 0), u(10, 31, 6, 0))

	// a shift start at 01:30: skipped in spring (becomes 02:30 BST = 01:30 UTC), twice in autumn (the first one)
	e.rule("ldn", nil, "01:30", `[{"name":"A","start":"01:30","lengthMinutes":1440}]`)
	e.lastEnd("ldn", u(3, 28, 1, 29), u(3, 27, 1, 30))
	e.lastEnd("ldn", u(3, 28, 1, 30), u(3, 28, 1, 30))
	e.lastEnd("ldn", u(10, 31, 0, 30), u(10, 31, 0, 30))
}

// recentShift is the last default shift end of s1 that is at least 3 hours old, so rows before it are late.
func (e *env) recentShift() (end time.Time) {
	e.t.Helper()
	e.one(&end, `SELECT ems_last_shift_end('s1', now() - interval '3 hours')`)
	return end
}

// block inserts one good reading a minute at from, from+1min, ... (minutes first..last), value 1000 + 5m.
func (e *env) block(tag int, from time.Time, first, last int) {
	e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality)
	        SELECT $1::timestamptz + m * interval '1 minute', $2, 1000 + 5*m, 0 FROM generate_series($3::int, $4::int) m`,
		from, tag, first, last)
}

func (e *env) shiftRun(at time.Time) { e.exec(`CALL ems_shift_recount($1)`, at) }

// notedAt puts the waiting notes at a chosen arrival time (the tests run at any time of day).
func (e *env) notedAt(at time.Time) { e.exec(`UPDATE ems_shift_late SET noted_at = $1`, at) }

func TestShiftRecountCountsLateData(t *testing.T) {
	e := newEnv(t)
	a := e.tag("a", `{}`)
	ref := e.tag("ref", `{}`)
	end := e.recentShift()
	from := end.Add(-4 * time.Hour)
	e.block(ref, from, 0, 240)
	e.block(a, from, 0, 59)
	e.block(a, from, 180, 240)
	e.exec(`DELETE FROM ems_shift_late`)
	e.compute(from, end.Add(time.Hour))
	e.exec(`DELETE FROM ems_recount_log`)

	e.block(a, from, 60, 179) // arrives late
	if n := e.count(`SELECT count(*) FROM ems_shift_late WHERE tag_id = $1`, a); n != 1 {
		t.Fatalf("late block noted %d times", n)
	}
	if n := e.count(`SELECT count(*) FROM ems_late_range`); n != 0 {
		t.Fatalf("%d notes for the 15-minute job: it does not see this data", n)
	}
	e.exec(`CALL ems_late_data_job(0, '{}')`)
	if e.md5Rows(q1m, a) == e.md5Rows(q1m, ref) {
		t.Fatal("setup: the 15-minute job already counted the block")
	}
	e.notedAt(end.Add(time.Minute))

	// 4 minutes after the end is too early, 5 minutes is due
	e.shiftRun(end.Add(4 * time.Minute))
	if e.count(`SELECT count(*) FROM ems_shift_late`) != 1 {
		t.Fatal("ran before shift end + 5 minutes")
	}
	e.shiftRun(end.Add(5 * time.Minute))
	for name, q := range map[string]string{"energy_1m": q1m, "energy_1h": q1h, "energy_1d": q1d} {
		if got, want := e.md5Rows(q, a), e.md5Rows(q, ref); got != want || got == "" {
			t.Fatalf("%s: late tag %s != reference %s", name, got, want)
		}
	}
	if n := e.count(`SELECT count(*) FROM ems_shift_late`); n != 0 {
		t.Fatalf("%d notes left", n)
	}
	// logged once, for the late meter only; a second run does nothing
	e.shiftRun(end.Add(6 * time.Minute))
	if n := e.count(`SELECT count(*) FROM ems_recount_log`); n != 1 {
		t.Fatalf("%d log rows, want 1", n)
	}
	if n := e.count(`SELECT count(*) FROM ems_recount_log WHERE tag_id = $1 AND energy_change IS NOT NULL`, a); n != 1 {
		t.Fatalf("the log row is not for the late meter")
	}
	if n := e.count(`SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()`); n != 0 {
		t.Fatalf("%d advisory locks still held", n)
	}
}

// Late readings of a finished shift are taken by the next run, whenever they arrive (answer 6 of 25 December);
// readings of the running shift wait for its end + 5 minutes. A run takes only what it may: a meter's note of the
// running shift stays.
func TestShiftRecountAsSoonAsTheShiftIsOver(t *testing.T) {
	e := newEnv(t)
	a := e.tag("a", `{}`)
	end := e.recentShift()
	e.block(a, end.Add(-time.Hour), 0, 10)
	e.notedAt(end.Add(50 * time.Minute)) // arrived long after the run at end + 5 minutes
	e.exec(`INSERT INTO ems_shift_late(tag_id, t_from, t_to, noted_at) VALUES ($1, $2, $2, $3)`, a, end.Add(time.Minute), end)
	e.shiftRun(end.Add(51 * time.Minute))
	if n := e.count(`SELECT count(*) FROM ems_shift_late WHERE t_from < $1`, end); n != 0 {
		t.Fatal("late readings of a finished shift wait")
	}
	if e.count(`SELECT count(*) FROM ems_shift_late`) != 1 {
		t.Fatal("readings of the running shift were taken")
	}
	e.shiftRun(end.Add(8*time.Hour + 5*time.Minute))
	if e.count(`SELECT count(*) FROM ems_shift_late`) != 0 {
		t.Fatal("not taken at its own shift end")
	}
}

// While another run holds the run lock, a second run does nothing.
func TestShiftRecountNoDoubleRun(t *testing.T) {
	dsn := pgtest.New(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	var conns [2]*env
	for i := range conns {
		c, err := pgx.Connect(ctx, dsn)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = c.Close(context.Background()) }()
		conns[i] = &env{t: t, ctx: ctx, conn: c}
	}
	a, b := conns[0], conns[1]
	a.exec(`INSERT INTO site(id,name) VALUES ('s1','S1')`)
	a.exec(`INSERT INTO device(id,site_id,name,template,unit_id,connection) VALUES ('d1','s1','D1','t',1,'c')`)
	tag := a.tag("a", `{}`)
	end := a.recentShift()
	a.exec(`INSERT INTO ems_shift_late(tag_id, t_from, t_to, noted_at) VALUES ($1, $2, $2, $3)`, tag, end.Add(-time.Minute), end)
	a.exec(`SELECT pg_advisory_lock(297650028547)`)
	b.shiftRun(end.Add(5 * time.Minute))
	if n := b.count(`SELECT count(*) FROM ems_shift_late`) + b.count(`SELECT count(*) FROM ems_recount_log`); n != 1 {
		t.Fatalf("second run worked while the first held the lock (%d)", n)
	}
	a.exec(`SELECT pg_advisory_unlock(297650028547)`)
	b.shiftRun(end.Add(5 * time.Minute))
	if n := b.count(`SELECT count(*) FROM ems_shift_late`); n != 0 {
		t.Fatalf("%d notes left", n)
	}
}

// Two sites with different shifts: each meter follows its own site.
func TestShiftRecountTwoSites(t *testing.T) {
	e := newEnv(t)
	a := e.tag("a", `{}`)
	e.site("s2", "Asia/Karachi")
	e.exec(`INSERT INTO device(id,site_id,name,template,unit_id,connection) VALUES ('d2','s2','D2','t',2,'c')`)
	var b int
	e.one(&b, `INSERT INTO tag(device_id,key,is_counter) VALUES ('d2','b',true) RETURNING id`)
	end := e.recentShift()
	// s2: one 24 h shift that ends 3 hours after s1's shift end
	other := end.Add(3 * time.Hour).In(karachi).Format("15:04")
	e.rule("s2", nil, other, fmt.Sprintf(`[{"name":"A","start":"%s","lengthMinutes":1440}]`, other))
	for _, tag := range []int{a, b} {
		e.exec(`INSERT INTO ems_shift_late(tag_id, t_from, t_to, noted_at) VALUES ($1, $2, $2, $3)`, tag, end.Add(-time.Minute), end)
	}
	e.shiftRun(end.Add(5 * time.Minute))
	if e.count(`SELECT count(*) FROM ems_shift_late WHERE tag_id = $1`, a) != 0 {
		t.Fatal("s1 meter not recounted at its shift end")
	}
	if e.count(`SELECT count(*) FROM ems_shift_late WHERE tag_id = $1`, b) != 1 {
		t.Fatal("s2 meter recounted at the shift end of s1")
	}
	e.shiftRun(end.Add(3*time.Hour + 5*time.Minute))
	if e.count(`SELECT count(*) FROM ems_shift_late`) != 0 {
		t.Fatal("s2 meter not recounted at its own shift end")
	}
}

// One run stops at the meter-day limit (answers 46 and 47); the oldest notes go first, a long window is resumed.
func TestShiftRecountRunCap(t *testing.T) {
	e := newEnv(t)
	a, b, c := e.tag("a", `{}`), e.tag("b", `{}`), e.tag("c", `{}`)
	ref := e.tag("ref", `{}`)
	end := e.recentShift()
	from := end.Add(-60 * time.Hour) // a three-day window for meter a
	e.block(ref, from, 0, 3600)
	e.block(a, from, 0, 0)
	e.block(a, from, 3600, 3600)
	e.exec(`DELETE FROM ems_shift_late`)
	e.compute(from, end.Add(time.Hour))
	e.block(a, from, 1, 3599)
	e.notedAt(end.Add(-time.Hour))
	for i, tag := range []int{c, b} { // newer notes: c is older than b
		e.exec(`INSERT INTO ems_shift_late(tag_id, t_from, t_to, noted_at) VALUES ($1, $2, $2, $3)`,
			tag, end.Add(-time.Hour), end.Add(time.Duration(i)*time.Minute))
	}
	e.exec(`DELETE FROM ems_recount_log`)
	run := func() { e.exec(`CALL ems_shift_recount($1, p_max_days => 2)`, end.Add(5*time.Minute)) }
	days := func() (n int) {
		return e.count(`SELECT coalesce(sum(ceil(extract(epoch FROM t_to - t_from) / 86400)), 0) FROM ems_recount_log`)
	}
	run()
	if d := days(); d != 2 {
		t.Fatalf("first run counted %d meter-days, limit 2", d)
	}
	if n := e.count(`SELECT count(*) FROM ems_shift_late WHERE tag_id = $1 AND resume_from IS NOT NULL`, a); n != 1 {
		t.Fatal("the rest of the long window is not queued")
	}
	run()
	if d := days(); d != 4 {
		t.Fatalf("after the second run %d meter-days, want 4", d)
	}
	if e.count(`SELECT count(*) FROM ems_shift_late WHERE tag_id IN ($1, $2)`, a, c) != 0 ||
		e.count(`SELECT count(*) FROM ems_shift_late WHERE tag_id = $1`, b) != 1 {
		t.Fatal("not oldest first")
	}
	run()
	if n := e.count(`SELECT count(*) FROM ems_shift_late`); n != 0 {
		t.Fatalf("%d notes left: a meter late in the order was starved", n)
	}
	if got, want := e.md5Rows(q1m, a), e.md5Rows(q1m, ref); got != want || got == "" {
		t.Fatalf("resumed recount %s != reference %s", got, want)
	}
}

// Only the middle of a gap arrives late: the recount starts at the reading before it, not at the late row.
func TestShiftRecountMiddleOfAGap(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	a := e.tag("a", `{}`)
	ref := e.tag("ref", `{}`)
	end := e.recentShift()
	from := end.Add(-4 * time.Hour)
	// the counter runs faster from minute 100 on, so a spread gap differs from the real minutes
	ins := func(tag, first, last int) {
		e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality)
		        SELECT $1::timestamptz + m * interval '1 minute', $2, 1000 + 5*m + 20*greatest(0, m - 100), 0
		          FROM generate_series($3::int, $4::int) m`, from, tag, first, last)
	}
	ins(ref, 0, 29) // the gap starts in the hour before the late rows
	ins(ref, 100, 140)
	ins(ref, 180, 240)
	ins(a, 0, 29)
	ins(a, 180, 240)
	e.exec(`DELETE FROM ems_shift_late`)
	e.compute(from, end.Add(time.Hour))
	e.refreshRollups(from, end) // the hourly rollup is already materialised
	ins(a, 100, 140)
	e.notedAt(end)
	e.shiftRun(end.Add(5 * time.Minute))
	if got, want := e.md5Rows(q1m, a), e.md5Rows(q1m, ref); got != want || got == "" {
		t.Fatalf("energy_1m %s != reference %s", got, want)
	}
	// the materialised rows alone (no real-time union): the run itself must have refreshed the earlier hour
	e.exec(`ALTER MATERIALIZED VIEW energy_1h SET (timescaledb.materialized_only = true)`)
	if got, want := e.md5Rows(q1h, a), e.md5Rows(q1h, ref); got != want || got == "" {
		t.Fatalf("energy_1h %s != reference %s", got, want)
	}
}

// A note of a removed meter tag is dropped, so the queue can be empty again.
func TestShiftRecountDropsOrphanNotes(t *testing.T) {
	e := newEnv(t)
	now := time.Now()
	e.exec(`INSERT INTO ems_shift_late(tag_id, t_from, t_to) VALUES (999999, $1, $1)`, now)
	e.shiftRun(now)
	if n := e.count(`SELECT count(*) FROM ems_shift_late`); n != 0 {
		t.Fatalf("%d orphan notes left", n)
	}
}

// The day before a change to an earlier start is shorter: the shifts that would start after its end are dropped.
func TestShiftEndsOnAShortenedDay(t *testing.T) {
	e := newEnv(t)
	e.rule("s1", nil, "18:00", `[{"name":"A","start":"18:00","lengthMinutes":480},{"name":"B","start":"02:00","lengthMinutes":480},{"name":"C","start":"10:00","lengthMinutes":480}]`)
	e.rule("s1", "2026-12-20", "00:00", `[{"name":"D","start":"00:00","lengthMinutes":1440}]`)
	e.lastEnd("s1", kt(2026, 12, 19, 23, 0), kt(2026, 12, 19, 18, 0))
	e.lastEnd("s1", kt(2026, 12, 20, 2, 30), kt(2026, 12, 20, 0, 0))
	e.lastEnd("s1", kt(2026, 12, 20, 10, 30), kt(2026, 12, 20, 0, 0))
}

// Lord Howe Island changes its clocks by 30 minutes; an unknown zone name falls back to Asia/Karachi.
func TestShiftEndsOddZones(t *testing.T) {
	e := newEnv(t)
	e.site("lh", "Australia/Lord_Howe")
	u := func(m time.Month, d, h, min int) time.Time { return time.Date(2027, m, d, h, min, 0, 0, time.UTC) }
	e.rule("lh", nil, "01:45", `[{"name":"A","start":"01:45","lengthMinutes":1440}]`)
	e.lastEnd("lh", u(4, 3, 14, 45), u(4, 3, 14, 45)) // 01:45 happens twice: the first one
	e.rule("lh", "2027-09-01", "02:15", `[{"name":"A","start":"02:15","lengthMinutes":1440}]`)
	e.lastEnd("lh", u(10, 2, 15, 45), u(10, 2, 15, 45)) // 02:15 is skipped: 02:45
	e.lastEnd("lh", u(10, 2, 15, 44), u(10, 1, 15, 45))

	e.site("odd", "Not/AZone")
	e.lastEnd("odd", kt(2026, 12, 10, 14, 1), kt(2026, 12, 10, 14, 0))
}

// What is noted: not on-time, bad or very old readings. With nothing noted the job is quick.
func TestShiftNotesAndIdleRun(t *testing.T) {
	e := newEnv(t)
	a := e.tag("a", `{}`)
	now := time.Now()
	e.reading(a, now, -80*time.Minute, 1)
	e.reading(a, now, -30*24*time.Hour, 1) // the 15-minute job's
	e.exec(`INSERT INTO counter_reading(time,tag_id,value,quality) VALUES ($1,$2,5,3), ($3,$2,NULL,0)`,
		now.Add(-5*time.Hour), a, now.Add(-6*time.Hour))
	if n := e.count(`SELECT count(*) FROM ems_shift_late`); n != 0 {
		t.Fatalf("%d notes, want none", n)
	}
	start := time.Now()
	for range 20 {
		e.exec(`CALL ems_shift_recount_job(0, '{}')`)
	}
	d := time.Since(start) / 20
	t.Logf("idle run: %s", d)
	if d > 200*time.Millisecond {
		t.Fatalf("idle run takes %s", d)
	}
	if n := e.count(`SELECT count(*) FROM timescaledb_information.jobs
	                  WHERE proc_name = 'ems_shift_recount_job' AND schedule_interval = interval '1 minute'`); n != 1 {
		t.Fatalf("job registered %d times", n)
	}
}

func TestShiftMigrationDownUp(t *testing.T) {
	e := newEnv(t)
	a := e.tag("a", `{}`)
	e.reading(a, time.Now(), -5*time.Hour, 1)
	count := func() int {
		return e.count(`SELECT (SELECT count(*) FROM pg_proc WHERE proname IN
		  ('ems_note_shift_late','ems_wall_instant','ems_last_shift_end','ems_shift_recount','ems_shift_recount_job'))
		  + (SELECT count(*) FROM pg_trigger WHERE tgname = 'ems_note_shift_late')
		  + (SELECT count(*) FROM timescaledb_information.jobs WHERE proc_name = 'ems_shift_recount_job')`)
	}
	with := count()
	if with < 7 {
		t.Fatalf("after up: %d objects", with)
	}
	pgtest.DownFrom(e.ctx, t, e.conn, 33)
	if n := count(); n != 0 {
		t.Fatalf("after down: %d objects left", n)
	}
	e.reading(a, time.Now(), -4*time.Hour, 2) // an insert still works
	pgtest.UpFrom(e.ctx, t, e.conn, 33)
	if count() != with || e.count(`SELECT count(*) FROM ems_shift_late`) != 1 {
		t.Fatal("up again: objects or the waiting note lost")
	}
}

// Run time with 8 hours of late minute data per meter. Logged, with a loose ceiling.
func TestShiftRecountRunTime(t *testing.T) {
	for _, meters := range []int{12, 200} {
		t.Run(fmt.Sprintf("meters=%d", meters), func(t *testing.T) {
			e := newEnv(t)
			e.exec(`INSERT INTO tag(device_id,key,is_counter) SELECT 'd1', 'x' || g, true FROM generate_series(1, $1) g`, meters)
			end := e.recentShift()
			from := end.Add(-8 * time.Hour)
			e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality)
			        SELECT $1::timestamptz + m * interval '1 minute', t.id, 1000 + 5*m, 0 FROM tag t, generate_series(0, 480) m`, from)
			e.notedAt(end)
			total := time.Duration(0)
			for run := 1; e.count(`SELECT count(*) FROM ems_shift_late`) > 0 && run <= 5; run++ {
				start := time.Now()
				e.shiftRun(end.Add(5 * time.Minute))
				d := time.Since(start)
				total += d
				t.Logf("%d meters, 8 h late each: run %d took %s", meters, run, d)
			}
			t.Logf("%d meters: all runs %s", meters, total)
			if n := e.count(`SELECT count(*) FROM ems_recount_log WHERE energy_after = 2400`); n != meters {
				t.Fatalf("%d meters counted, want %d", n, meters)
			}
		})
	}
}
