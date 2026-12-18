package energy_test

import (
	"fmt"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

// Owner answer of 2026-12-18 ("one zero row"): a stretch in which the counter did not move is ONE status 0 row, and its
// minutes count as measured coverage in every hour, day and month it covers (ems_energy), not only in the first.

type covRow struct {
	ts       time.Time
	energy   string
	nOK      int
	nGap     int
	minutes  int
	expected int
	complete bool
}

func (e *env) cov(tag int, from, to time.Time, grain string) []covRow {
	e.t.Helper()
	rows, err := e.conn.Query(e.ctx, `SELECT ts, energy::text, n_ok, n_gap, minutes, expected_minutes, complete
	  FROM ems_energy(ARRAY[$1::int], $2, $3, $4) ORDER BY ts`, tag, from, to, grain)
	if err != nil {
		e.t.Fatal(err)
	}
	defer rows.Close()
	var out []covRow
	for rows.Next() {
		var r covRow
		if err := rows.Scan(&r.ts, &r.energy, &r.nOK, &r.nGap, &r.minutes, &r.expected, &r.complete); err != nil {
			e.t.Fatal(err)
		}
		out = append(out, r)
	}
	return out
}

// A 3-day zero stretch from Mar 1 10:00 to Mar 4 10:00 (Asia/Karachi), with the rollups materialised.
func zeroStretch(t *testing.T) (*env, int, time.Time) {
	e := newEnv(t)
	e.spreadOn()
	tag, b := e.gapOf(3*24*time.Hour, 0)
	e.refreshRollups(b.Add(-24*time.Hour), b.Add(5*24*time.Hour))
	return e, tag, b
}

func TestZeroStretchCoverageAtHourDayMonthGrain(t *testing.T) {
	e, tag, _ := zeroStretch(t)
	d := func(day, hour int) time.Time { return time.Date(2025, 3, day, hour, 0, 0, 0, karachi) }
	// hour grain, wholly inside the stretch: 60 measured minutes in every hour
	hs := e.cov(tag, d(2, 0), d(2, 5), "hour")
	if len(hs) != 5 {
		t.Fatalf("hours %+v", hs)
	}
	for _, r := range hs {
		if r.minutes != 60 || r.nOK != 60 || r.nGap != 0 || r.energy != "0" || r.expected != 60 || !r.complete {
			t.Fatalf("hour %+v", r)
		}
	}
	// hour grain over the start: the first hour holds the minutes from the first reading on
	hs = e.cov(tag, d(1, 10), d(1, 12), "hour")
	if len(hs) != 2 || hs[0].minutes != 60 || hs[0].nOK != 60 || hs[1].minutes != 60 || !hs[1].complete {
		t.Fatalf("first hours %+v", hs)
	}
	// day grain, whole days inside the stretch
	ds := e.cov(tag, d(2, 0), d(4, 0), "day")
	if len(ds) != 2 {
		t.Fatalf("days %+v", ds)
	}
	for _, r := range ds {
		if r.minutes != 1440 || r.nOK != 1440 || r.nGap != 0 || !r.complete {
			t.Fatalf("day %+v", r)
		}
	}
	// the day the stretch starts: 14 h of minutes (10:00 to midnight), not the whole stretch
	ds = e.cov(tag, d(1, 0), d(2, 0), "day")
	if len(ds) != 1 || ds[0].minutes != 840 || ds[0].nOK != 840 {
		t.Fatalf("start day %+v", ds)
	}
	// a window that starts in the middle of the stretch (the row lies before it): days are clipped, hours are whole
	ds = e.cov(tag, d(2, 12), d(3, 12), "day")
	if len(ds) != 2 || ds[0].minutes != 720 || ds[1].minutes != 720 || !ds[0].complete || !ds[1].complete {
		t.Fatalf("clipped days %+v", ds)
	}
	hs = e.cov(tag, d(2, 12), d(3, 12), "hour")
	if len(hs) != 24 {
		t.Fatalf("clipped hours %d", len(hs))
	}
	// month grain: every minute of the stretch exactly once
	ms := e.cov(tag, d(1, 0), d(8, 0), "month")
	if len(ms) != 1 || ms[0].minutes != 3*1440 || ms[0].nOK != 3*1440 || ms[0].nGap != 0 {
		t.Fatalf("month %+v", ms)
	}
	// and the totals at hour grain equal the totals at day grain
	var hSum, dSum int
	for _, r := range e.cov(tag, d(1, 0), d(8, 0), "hour") {
		hSum += r.minutes
	}
	for _, r := range e.cov(tag, d(1, 0), d(8, 0), "day") {
		dSum += r.minutes
	}
	if hSum != 3*1440 || dSum != hSum {
		t.Fatalf("minutes at hour grain %d, at day grain %d", hSum, dSum)
	}
}

// A late reading inside the stretch: a recount from inside it replaces the one row with two, the list of stretches
// follows, and nothing of the old row is left.
func TestZeroStretchRecountSplitsAndListFollows(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	tag, b := e.gapOf(3*24*time.Hour, 0)
	e.reading(tag, b, 10*time.Second+24*time.Hour, 1_000_000) // same counter value a day into the stretch
	e.compute(b.Add(12*time.Hour), b.Add(3*24*time.Hour+time.Hour))
	rs := e.rows(tag)
	if len(rs) != 2 || rs[0].Span != 1440 || rs[1].Span != 2*1440 || rs[0].Status != 0 || rs[1].Status != 0 {
		t.Fatalf("rows %s", show(rs))
	}
	if n := e.count(`SELECT count(*)::int FROM energy_zero_stretch WHERE tag_id=$1`, tag); n != 2 {
		t.Fatalf("stretch rows %d", n)
	}
	var sum int
	e.one(&sum, `SELECT sum(span_minutes)::int FROM energy_zero_stretch WHERE tag_id=$1`, tag)
	if sum != 3*1440 {
		t.Fatalf("stretch minutes %d", sum)
	}
}

// Down turns the stretch rows back into the single status 1 row of before; up builds the single zero row again.
func TestZeroStretchDownUp(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	tag, b := e.gapOf(2*24*time.Hour, 0)
	pgtest.DownFrom(e.ctx, t, e.conn, spreadMigration(t))
	rs := e.rows(tag)
	if len(rs) != 1 || rs[0].Status != 1 || rs[0].Span != 2*1440 || !deltaIs(rs[0], "0") {
		t.Fatalf("after down %s", show(rs))
	}
	pgtest.UpFrom(e.ctx, t, e.conn, spreadMigration(t))
	e.spreadOn()
	e.exec(`DELETE FROM energy_1m`)
	e.compute(b, b.Add(2*24*time.Hour+time.Hour))
	rs = e.rows(tag)
	if len(rs) != 1 || rs[0].Status != 0 || rs[0].Span != 2*1440 {
		t.Fatalf("after up %s", show(rs))
	}
	_ = fmt.Sprint()
}
