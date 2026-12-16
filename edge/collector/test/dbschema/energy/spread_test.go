package energy_test

import (
	"fmt"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

// Gap energy spread evenly per minute (plan item C-2, OD-03, migration 0020). Every example is small enough to
// check by hand. Existing tests in this package use 2025 data, which lies before the migration time, so they keep
// proving the single-row behaviour; these tests move effective_from far back first (spreadOn).

func (e *env) spreadOn() {
	e.exec(`UPDATE ems_gap_spread_setting SET enabled = true, effective_from = '2000-01-01+00'`)
}

func (e *env) refreshRollups(from, to time.Time) {
	e.exec(`CALL refresh_continuous_aggregate('energy_1h', $1::timestamptz, $2::timestamptz)`, from, to)
	e.exec(`CALL refresh_continuous_aggregate('energy_1d', $1::timestamptz, $2::timestamptz)`, from.Add(-72*time.Hour), to.Add(72*time.Hour))
}

// 10-minute gap of 100 kWh (counter in Wh) over the 18:00 peak start: 10 kWh a minute, five minutes in each hour.
func TestSpreadGapCrossesPeakStart(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	tag := e.tag("energy_wh", `{}`)
	b := time.Date(2025, 3, 10, 17, 0, 0, 0, karachi)
	e.reading(tag, b, 55*time.Minute+10*time.Second, 1_000_000) // 17:55:10
	e.reading(tag, b, 65*time.Minute+10*time.Second, 1_100_000) // 18:05:10, gap of 10 minute slots
	e.compute(b, b.Add(2*time.Hour))
	rs := e.rows(tag)
	if len(rs) != 10 {
		t.Fatalf("rows %+v", rs)
	}
	for i, r := range rs {
		if r.Status != 1 || r.Span != 1 || !deltaIs(r, "10000") || !r.Bucket.Equal(b.Add(55*time.Minute+time.Duration(i)*time.Minute)) {
			t.Fatalf("row %d = %+v", i, r)
		}
	}
	e.refreshRollups(b.Add(-time.Hour), b.Add(3*time.Hour))
	type h struct {
		hour           time.Time
		energy         string
		nGap, nOK, min int64
	}
	var got []h
	q, err := e.conn.Query(e.ctx, `SELECT bucket, energy::text, n_gap, n_ok, minutes FROM energy_1h WHERE tag_id=$1 ORDER BY bucket`, tag)
	if err != nil {
		t.Fatal(err)
	}
	for q.Next() {
		var x h
		if err := q.Scan(&x.hour, &x.energy, &x.nGap, &x.nOK, &x.min); err != nil {
			t.Fatal(err)
		}
		got = append(got, x)
	}
	q.Close()
	// 17:00-18:00 holds minutes 17:55..17:59, 18:00-19:00 holds 18:00..18:04: 50 kWh each, 5 estimated minutes each
	if len(got) != 2 || !got[0].hour.Equal(b) || got[0].energy != "50000" || got[0].nGap != 5 || got[0].min != 5 ||
		!got[1].hour.Equal(b.Add(time.Hour)) || got[1].energy != "50000" || got[1].nGap != 5 || got[1].min != 5 {
		t.Fatalf("hours %+v", got)
	}
}

// 23:55:10 to 00:05:10 Asia/Karachi: five minutes to each local day.
func TestSpreadGapAtKarachiDayBoundary(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	tag := e.tag("energy_wh", `{}`)
	b := time.Date(2025, 3, 10, 23, 0, 0, 0, karachi)
	e.reading(tag, b, 55*time.Minute+10*time.Second, 5_000_000)
	e.reading(tag, b, 65*time.Minute+10*time.Second, 5_100_000)
	e.compute(b, b.Add(2*time.Hour))
	e.refreshRollups(b.Add(-24*time.Hour), b.Add(48*time.Hour))
	var d1, d2 string
	e.one(&d1, `SELECT energy::text FROM energy_1d WHERE tag_id=$1 AND bucket = $2`, tag, time.Date(2025, 3, 10, 0, 0, 0, 0, karachi))
	e.one(&d2, `SELECT energy::text FROM energy_1d WHERE tag_id=$1 AND bucket = $2`, tag, time.Date(2025, 3, 11, 0, 0, 0, 0, karachi))
	if d1 != "50000" || d2 != "50000" {
		t.Fatalf("days %s %s", d1, d2)
	}
}

// 100 units over 3 minutes: whole units, 33 + 33 + 34 = 100, never more or less than the counter difference.
func TestSpreadRoundingAddsUpExactly(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	tag := e.tag("energy_wh", `{}`)
	b := time.Date(2025, 3, 10, 10, 0, 0, 0, karachi)
	e.reading(tag, b, 10*time.Second, 500)
	e.reading(tag, b, 3*time.Minute+10*time.Second, 600)
	e.compute(b, b.Add(time.Hour))
	rs := e.rows(tag)
	if len(rs) != 3 || !deltaIs(rs[0], "33") || !deltaIs(rs[1], "33") || !deltaIs(rs[2], "34") {
		t.Fatalf("rows %+v", rs)
	}
}

// A gap of exactly two minute slots (one missing minute) gives two rows; two readings in one minute are no gap.
func TestSpreadSmallestGapAndSameMinute(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	tag := e.tag("energy_wh", `{}`)
	b := time.Date(2025, 3, 10, 10, 0, 0, 0, karachi)
	e.reading(tag, b, 10*time.Second, 1000)
	e.reading(tag, b, 40*time.Second, 1010) // same minute: the later reading wins the slot
	e.reading(tag, b, 2*time.Minute+10*time.Second, 1050)
	e.compute(b, b.Add(time.Hour))
	rs := e.rows(tag)
	if len(rs) != 2 || rs[0].Status != 1 || !deltaIs(rs[0], "20") || !deltaIs(rs[1], "20") {
		t.Fatalf("rows %+v", rs)
	}
}

// Data without gaps: rows are identical with spreading on and off, and a gap-free day equals the old function.
func TestSpreadNoGapIdenticalToToday(t *testing.T) {
	e := newEnv(t)
	tag := e.tag("energy_wh", `{}`)
	b := time.Date(2025, 3, 10, 10, 0, 0, 0, karachi)
	fillMinutes(e, tag, b, []int{0, 1, 2, 3, 4, 5, 6, 7, 8, 9})
	snap := func() string {
		var s string
		e.one(&s, `SELECT coalesce(string_agg(concat_ws('|', bucket, tag_id, delta, span_minutes, status, prev_value, cur_value, prev_time, cur_time), ';' ORDER BY bucket), '') FROM energy_1m`)
		return s
	}
	e.exec(`UPDATE ems_gap_spread_setting SET enabled = false`)
	e.compute(b, b.Add(time.Hour))
	off := snap()
	e.exec(`DELETE FROM energy_1m`)
	e.spreadOn()
	e.compute(b, b.Add(time.Hour))
	if on := snap(); on != off || off == "" {
		t.Fatalf("on %q\noff %q", on, off)
	}
}

// Off, or an end reading before effective_from: today's single row.
func TestSpreadOffAndBeforeEffectiveFromKeepToday(t *testing.T) {
	e := newEnv(t)
	tag := e.tag("energy_wh", `{}`)
	b := time.Date(2025, 3, 10, 10, 0, 0, 0, karachi)
	fillMinutes(e, tag, b, []int{0, 1, 2, 3, 7, 8, 9})
	check := func(label string) {
		e.exec(`DELETE FROM energy_1m`)
		e.compute(b, b.Add(time.Hour))
		rs := e.rows(tag)
		if len(rs) != 6 || rs[3].Status != 1 || rs[3].Span != 4 || !deltaIs(rs[3], "40") {
			t.Fatalf("%s: rows %+v", label, rs)
		}
	}
	e.exec(`UPDATE ems_gap_spread_setting SET enabled = false, effective_from = '2000-01-01+00'`)
	check("disabled")
	e.exec(`UPDATE ems_gap_spread_setting SET enabled = true, effective_from = '2030-01-01+00'`)
	check("before effective_from")
	e.exec(`UPDATE ems_gap_spread_setting SET effective_from = $1`, b.Add(7*time.Minute+10*time.Second)) // end reading exactly at the edge is spread
	e.exec(`DELETE FROM energy_1m`)
	e.compute(b, b.Add(time.Hour))
	if rs := e.rows(tag); len(rs) != 9 {
		t.Fatalf("at the edge: rows %+v", rs)
	}
}

// A gap across a counter wrap, or a reset, is not decided by OD-03: it stays as today.
func TestSpreadRolloverAndResetGapsStayAsToday(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	tag := e.tag("energy_wh", `{"rollover_modulus":"1000"}`)
	b := time.Date(2025, 3, 10, 10, 0, 0, 0, karachi)
	e.reading(tag, b, 10*time.Second, 990)
	e.reading(tag, b, 5*time.Minute+10*time.Second, 10) // wrapped over a 5 minute gap: 20 units, one row
	e.compute(b, b.Add(time.Hour))
	if rs := e.rows(tag); len(rs) != 1 || rs[0].Status != 3 || rs[0].Span != 5 || !deltaIs(rs[0], "20") {
		t.Fatalf("rollover rows %+v", rs)
	}
	tag2 := e.tag("energy_wh2", `{}`)
	e.reading(tag2, b, 10*time.Second, 500)
	e.reading(tag2, b, 5*time.Minute+10*time.Second, 100)
	e.compute(b, b.Add(time.Hour))
	if rs := e.rows(tag2); len(rs) != 1 || rs[0].Status != 2 || rs[0].Delta != nil {
		t.Fatalf("reset rows %+v", rs)
	}
}

// Recompute is idempotent, a window that starts inside the gap gives the same rows, and a back-filled gap loses its rows.
func TestSpreadIdempotentSeedAndBackfill(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	tag := e.tag("energy_wh", `{}`)
	b := time.Date(2025, 3, 10, 17, 0, 0, 0, karachi)
	e.reading(tag, b, 55*time.Minute+10*time.Second, 1_000_000)
	e.reading(tag, b, 65*time.Minute+10*time.Second, 1_100_000)
	e.compute(b, b.Add(2*time.Hour))
	first := show(e.rows(tag))
	e.compute(b, b.Add(2*time.Hour))
	e.compute(b.Add(time.Hour), b.Add(2*time.Hour)) // window starts inside the gap; the reading before it seeds the interval
	if again := show(e.rows(tag)); again != first {
		t.Fatalf("not stable:\n%s\n%s", first, again)
	}
	// readings back-inserted in the middle of the gap: two shorter gaps, still adding up to the same total
	e.reading(tag, b, 60*time.Minute+10*time.Second, 1_050_000)
	e.compute(b, b.Add(2*time.Hour))
	rs := e.rows(tag)
	var sum int64
	for _, r := range rs {
		sum += mustInt(t, *r.Delta)
	}
	if len(rs) != 10 || sum != 100_000 {
		t.Fatalf("after back-insert: %d rows, sum %d", len(rs), sum)
	}
}

func show(rs []row) string {
	var s string
	for _, r := range rs {
		d := "NULL"
		if r.Delta != nil {
			d = *r.Delta
		}
		s += fmt.Sprintf("%s %s span=%d status=%d; ", r.Bucket.UTC().Format(time.RFC3339), d, r.Span, r.Status)
	}
	return s
}

func mustInt(t *testing.T, s string) int64 {
	t.Helper()
	var v int64
	if _, err := fmt.Sscan(s, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

// 0020 on a database at 0016, down and up again; spread rows survive the down, and the old behaviour returns.
func TestSpreadMigrationDownUp(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	tag := e.tag("energy_wh", `{}`)
	b := time.Date(2025, 3, 10, 10, 0, 0, 0, karachi)
	fillMinutes(e, tag, b, []int{0, 1, 2, 3, 7, 8, 9})
	e.compute(b, b.Add(time.Hour))
	if rs := e.rows(tag); len(rs) != 9 {
		t.Fatalf("spread rows %+v", rs)
	}
	pgtest.DownFrom(e.ctx, t, e.conn, 20)
	var n int
	e.one(&n, `SELECT (to_regclass('ems_gap_spread_setting') IS NOT NULL)::int`)
	if n != 0 {
		t.Fatal("down left the setting table")
	}
	e.exec(`DELETE FROM energy_1m`)
	e.compute(b, b.Add(time.Hour))
	if rs := e.rows(tag); len(rs) != 6 || rs[3].Span != 4 {
		t.Fatalf("old behaviour after down: %+v", rs)
	}
	pgtest.UpFrom(e.ctx, t, e.conn, 20)
	e.one(&n, `SELECT count(*)::int FROM ems_gap_spread_setting WHERE enabled`)
	if n != 1 {
		t.Fatal("up did not create the setting row")
	}
}
