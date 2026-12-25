package energy_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

// More tests for db/migrations/0033 (plan item F-7).

// last06 is the last 06:00 (the end of shift C, which started at 22:00 the day before) at least 3 hours ago.
func last06() time.Time {
	t := time.Now().Add(-3 * time.Hour).In(karachi)
	end := kt(t.Year(), t.Month(), t.Day(), 6, 0)
	if end.After(t) {
		end = end.AddDate(0, 0, -1)
	}
	return end
}

// sum is the counted energy of a meter in [from, to).
func (e *env) sum(tag int, from, to time.Time) (n int) {
	e.t.Helper()
	e.one(&n, `SELECT coalesce(sum(delta) FILTER (WHERE status IN (0,1,3)), 0)::int FROM energy_1m
	            WHERE tag_id = $1 AND bucket >= $2 AND bucket < $3`, tag, from, to)
	return n
}

// The link is cut from 3 h before a shift end to 1 h after it. The first live reading arrives first, then the stored
// ones. Before the recount the finished shift is too high; the next run of the job puts it right.
func TestShiftRecountOutageAcrossShiftEnd(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	a := e.tag("a", `{}`)
	end := e.recentShift()
	s, r := end.Add(-3*time.Hour), end.Add(time.Hour)
	ins := func(first, last int) { // 1 unit a minute up to minute 120, then 10
		e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality)
		  SELECT $1::timestamptz + m * interval '1 minute', $2, 1000 + least(m, 120) + 10*greatest(0, m - 120), 0
		    FROM generate_series($3::int, $4::int) m`, s.Add(-time.Hour), a, first, last)
	}
	ins(0, 60) // up to the outage
	e.compute(s.Add(-2*time.Hour), s.Add(time.Minute))
	ins(300, 300) // the first live reading after the outage
	e.compute(r.Add(-2*time.Hour), r.Add(time.Minute))
	e.exec(`DELETE FROM ems_shift_late`)
	ins(61, 299)                                       // the stored readings
	e.compute(r.Add(-2*time.Hour), r.Add(time.Minute)) // what the 5-minute job does
	truth := 1260                                      // counter at the shift end minus counter at the outage start
	before := e.sum(a, s, end)
	e.shiftRun(r.Add(time.Minute))
	after := e.sum(a, s, end)
	t.Logf("finished shift from the outage start: before %d, after %d, true %d", before, after, truth)
	if before == truth {
		t.Fatal("setup: already right before the recount")
	}
	if after != truth || e.sum(a, end, r) != 600 {
		t.Fatalf("shift %d (true %d), next shift %d (true 600)", after, truth, e.sum(a, end, r))
	}
}

// Shifts B 14-22, C 22-06 and A 06-14: late readings of the night shift, over midnight, change shift C only, and a
// second run changes nothing.
func TestShiftRecountNightShiftOnly(t *testing.T) {
	e := newEnv(t)
	a := e.tag("a", `{}`)
	end := last06()
	c, b := end.Add(-8*time.Hour), end.Add(-16*time.Hour)
	e.block(a, b, 0, 720) // B complete, C up to 02:00
	e.exec(`DELETE FROM ems_shift_late`)
	e.compute(b, end.Add(time.Hour))
	shiftB := e.md5Rows(q1m+` AND bucket < '`+c.Format(time.RFC3339)+`'`, a)
	if got := e.sum(a, c, end); got != 1200 {
		t.Fatalf("setup: shift C %d, want 1200", got)
	}
	e.block(a, b, 721, 960) // 02:00 to 06:00 arrives late
	e.shiftRun(end.Add(5 * time.Minute))
	if got := e.sum(a, c, end); got != 2400 {
		t.Fatalf("shift C %d, want 2400", got)
	}
	if got := e.md5Rows(q1m+` AND bucket < '`+c.Format(time.RFC3339)+`'`, a); got != shiftB || e.sum(a, b, c) != 2400 {
		t.Fatal("shift B changed")
	}
	if e.sum(a, end, end.Add(8*time.Hour)) != 0 {
		t.Fatal("shift A has energy")
	}
	all, logs := e.md5Rows(q1m, a), e.count(`SELECT count(*) FROM ems_recount_log`)
	e.shiftRun(end.Add(5 * time.Minute))
	e.shiftRun(end.Add(6 * time.Minute))
	if e.md5Rows(q1m, a) != all || e.count(`SELECT count(*) FROM ems_recount_log`) != logs {
		t.Fatal("a second run changed something")
	}
}

// A jump that arrives late is held by the Max kW guard, not counted.
func TestShiftRecountHeldReading(t *testing.T) {
	e := newEnv(t)
	e.exec(`UPDATE energy_guard_setting SET effective_from = '2000-01-01+00'`)
	a := e.tag("a", `{}`)
	e.exec(`UPDATE tag SET unit = 'Wh' WHERE id = $1`, a)
	end := e.recentShift()
	from := end.Add(-4 * time.Hour)
	e.block(a, from, 0, 29)
	e.exec(`DELETE FROM ems_shift_late`)
	e.compute(from, end)
	e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality)
	        SELECT $1::timestamptz + m * interval '1 minute', $2, CASE WHEN m < 35 THEN 1000 + 5*m ELSE 900000000 + 5*m END, 0
	          FROM generate_series(30, 40) m`, from, a)
	e.shiftRun(end.Add(5 * time.Minute))
	if n := e.count(`SELECT count(*) FROM energy_held WHERE tag_id = $1`, a); n != 1 {
		t.Fatalf("%d held jumps, want 1", n)
	}
	if got := e.sum(a, from, end); got != 39*5 { // 40 minutes of 5, the held one left out
		t.Fatalf("counted %d, want %d", got, 39*5)
	}
}

// A rejected reading is skipped when the window is chosen: it starts at the good reading before it.
func TestShiftRecountSkipsARejectedReading(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	e.exec(`UPDATE energy_guard_setting SET effective_from = '2000-01-01+00'`)
	a, ref := e.tag("a", `{}`), e.tag("ref", `{}`)
	e.exec(`UPDATE tag SET unit = 'Wh'`)
	end := e.recentShift()
	from := end.Add(-6 * time.Hour)
	e.block(a, from, 0, 29)
	e.block(ref, from, 0, 29)
	e.reading(a, from, 100*time.Minute, 900000000) // the wrong reading
	e.compute(from, end)
	var prev time.Time
	e.one(&prev, `SELECT prev_time FROM energy_held WHERE tag_id = $1`, a)
	e.exec(`SELECT ems_energy_review($1, $2, 'reject', $3, 'tester', 'wrong reading')`, a, prev, from.Add(100*time.Minute))
	e.exec(`CALL ems_late_data_job(0, '{}')`)
	e.exec(`DELETE FROM ems_shift_late`)
	e.refreshRollups(from, end)
	e.block(ref, from, 130, 240)
	e.compute(from, end)
	e.block(a, from, 130, 240) // arrives late
	e.shiftRun(end.Add(5 * time.Minute))
	if got, want := e.md5Rows(q1m, a), e.md5Rows(q1m, ref); got != want || got == "" {
		t.Fatalf("energy_1m %s != reference %s", got, want)
	}
	// the materialised rows alone: the run itself must have refreshed the earlier hour
	e.exec(`ALTER MATERIALIZED VIEW energy_1h SET (timescaledb.materialized_only = true)`)
	if got, want := e.md5Rows(q1h, a), e.md5Rows(q1h, ref); got != want || got == "" {
		t.Fatalf("energy_1h %s != reference %s", got, want)
	}
	var starts time.Time
	e.one(&starts, `SELECT t_from FROM ems_recount_log ORDER BY id DESC LIMIT 1`)
	if !starts.Equal(from.Add(29 * time.Minute)) {
		t.Fatalf("window starts at %s, want the good reading before the rejected one", starts)
	}
}

// A meter retired during the shift is still recounted; the retirement date decides in the totals, as before.
func TestShiftRecountRetiredMeter(t *testing.T) {
	e := newEnv(t)
	a := e.tag("a", `{}`)
	end := e.recentShift()
	from := end.Add(-4 * time.Hour)
	e.block(a, from, 0, 59)
	e.compute(from, end)
	e.exec(`UPDATE device SET enabled = false WHERE id = 'd1'`)
	e.exec(`INSERT INTO app.device_retirement(device_id, retired_at) VALUES ('d1', $1)`, from.Add(2*time.Hour))
	e.exec(`DELETE FROM ems_shift_late`)
	e.block(a, from, 60, 180)
	e.shiftRun(end.Add(5 * time.Minute))
	if got := e.sum(a, from, end); got != 900 {
		t.Fatalf("counted %d, want 900", got)
	}
	if e.count(`SELECT count(*) FROM app.device_retirement`) != 1 {
		t.Fatal("retirement date touched")
	}
}

// A unit correction waits for the recount; afterwards both sides of the shift end are in the new unit.
func TestShiftRecountAndUnitCorrectionOverAShiftEnd(t *testing.T) {
	e := newEnv(t)
	a := e.tag("a", `{}`)
	e.exec(`UPDATE tag SET unit = 'kWh' WHERE id = $1`, a)
	end := last06()
	from := end.Add(-time.Hour)
	e.block(a, from, 0, 29)
	e.block(a, from, 90, 120)
	e.exec(`DELETE FROM ems_shift_late`)
	e.compute(from, end.Add(2*time.Hour))
	e.block(a, from, 30, 89) // late, over the shift end at minute 60
	e.exec(`UPDATE tag SET meta = meta || '{"pending_unit":"Wh","pending_factor":"1000"}' WHERE id = $1`, a)
	_, err := e.conn.Exec(e.ctx, `SELECT ems_correct_counter_unit($1, 1000, 'test', 'tester')`, a)
	if err == nil || !strings.Contains(err.Error(), "A recount of this counter is waiting") {
		t.Fatalf("correction not refused while a recount waits: %v", err)
	}
	if !strings.Contains(err.Error(), "about 10 minutes after that shift ends") {
		t.Fatalf("the refusal gives no time: %v", err)
	}
	e.shiftRun(end.Add(2 * time.Hour))
	e.exec(`SELECT ems_finish_unit_correction(ems_correct_counter_unit($1, 1000, 'test', 'tester'))`, a)
	if before, after := e.sum(a, from, end), e.sum(a, end, end.Add(time.Hour)); before != 300000 || after != 300000 {
		t.Fatalf("shift C %d, shift A %d, want 300000 each", before, after)
	}
}

// A run that fails at the rollup refresh keeps the notes (answer 58) and has already logged the change.
func TestShiftRecountFailureIsRepeated(t *testing.T) {
	e := newEnv(t)
	a := e.tag("a", `{}`)
	end := e.recentShift()
	e.block(a, end.Add(-time.Hour), 0, 30)
	var def string
	e.one(&def, `SELECT pg_get_functiondef('ems_refresh_late_cagg'::regproc)`)
	e.exec(`CREATE OR REPLACE PROCEDURE ems_refresh_late_cagg(p_cagg text, p_from timestamptz, p_to timestamptz)
	        LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refresh refused'; END $$`)
	if _, err := e.conn.Exec(e.ctx, `CALL ems_shift_recount($1)`, end.Add(5*time.Minute)); err == nil {
		t.Fatal("run did not fail")
	}
	if e.count(`SELECT count(*) FROM ems_shift_late`) != 1 {
		t.Fatal("note lost")
	}
	if e.count(`SELECT count(*) FROM ems_recount_log WHERE energy_change = 150`) != 1 {
		t.Fatal("change not logged")
	}
	e.exec(`SELECT pg_advisory_unlock_all()`) // the job's session would have ended
	e.exec(def)
	e.shiftRun(end.Add(5 * time.Minute))
	if e.count(`SELECT count(*) FROM ems_shift_late`) != 0 {
		t.Fatal("not repeated")
	}
}

// Several notes of one meter are covered by one window; the Max kW guard's lock does not stop a run.
func TestShiftRecountSeveralNotesBesideTheGuardLock(t *testing.T) {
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
	e, other := conns[0], conns[1]
	e.exec(`INSERT INTO site(id,name) VALUES ('s1','S1')`)
	e.exec(`INSERT INTO device(id,site_id,name,template,unit_id,connection) VALUES ('d1','s1','D1','t',1,'c')`)
	a := e.tag("a", `{}`)
	end := e.recentShift()
	from := end.Add(-6 * time.Hour)
	e.block(a, from, 200, 260)
	e.block(a, from, 0, 30)
	other.exec(`SELECT pg_advisory_lock(297650028546)`) // held while a Max kW is saved
	e.shiftRun(end.Add(5 * time.Minute))
	if n := e.count(`SELECT count(*) FROM ems_shift_late`); n != 0 {
		t.Fatalf("%d notes left", n)
	}
	if got := e.sum(a, from, end); got != 260*5 {
		t.Fatalf("counted %d, want %d", got, 260*5)
	}
}

// The edges of what is noted, and an insert by a login with no right on the queue.
func TestShiftNoteEdges(t *testing.T) {
	e := newEnv(t)
	a := e.tag("a", `{}`)
	now := time.Now()
	e.reading(a, now, -100*time.Minute, 1)
	if e.count(`SELECT count(*) FROM ems_shift_late`) != 1 {
		t.Fatal("100 minutes old: not noted")
	}
	e.reading(a, now, -132*time.Hour, 1) // five and a half days: the hole between the two queues
	if e.count(`SELECT (SELECT count(*) FROM ems_shift_late) + (SELECT count(*) FROM ems_late_range)`) != 2 {
		t.Fatal("5.5 days old: noted nowhere")
	}
	e.exec(`GRANT INSERT ON counter_reading TO ems_app_rw`)
	e.exec(`SET ROLE ems_app_rw`)
	e.reading(a, now, -3*time.Hour, 2)
	e.exec(`RESET ROLE`)
	if e.count(`SELECT count(*) FROM ems_shift_late`) < 2 {
		t.Fatal("not noted for another login")
	}
}

// Down and up again on a filled database, with the time it takes.
func TestShiftMigrationOnAFilledDatabase(t *testing.T) {
	e := newEnv(t)
	e.exec(`INSERT INTO tag(device_id,key,is_counter) SELECT 'd1', 'x' || g, true FROM generate_series(1, 200) g`)
	end := e.recentShift()
	e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality)
	        SELECT $1::timestamptz + m * interval '1 minute', t.id, 1000 + 5*m, 0 FROM tag t, generate_series(0, 1439) m`,
		end.Add(-24*time.Hour))
	notes := e.count(`SELECT count(*) FROM ems_shift_late`)
	start := time.Now()
	pgtest.DownFrom(e.ctx, t, e.conn, 33)
	down := time.Since(start)
	start = time.Now()
	pgtest.UpFrom(e.ctx, t, e.conn, 33)
	t.Logf("200 meters, 288000 readings, %d notes: down %s, up %s", notes, down, time.Since(start))
	if e.count(`SELECT count(*) FROM ems_shift_late`) != notes || notes == 0 {
		t.Fatal("waiting notes lost")
	}
	e.shiftRun(end.Add(5 * time.Minute))
	if e.count(`SELECT count(*) FROM ems_shift_late`) == notes {
		t.Fatal("run after up does nothing")
	}
}
