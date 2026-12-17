package energy_test

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

// C-2 with the one shared body of migration 0020: the tag function and the late-data job apply the gap-spread rules,
// and energy_unallocated stays correct when a recount changes a gap.

// longGapMinutes: 60 minutes of readings, a gap of 25 hours, 30 minutes of readings, a gap of 8 days, 30 minutes.
func longGapReadings(e *env, d0 time.Time, tag int) {
	e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality)
	        SELECT $1::timestamptz + m * interval '1 minute', $2, 1000 + 10*m, 0
	          FROM generate_series(0, 59) m`, d0, tag)
	g1 := 59 + 25*60
	e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality)
	        SELECT $1::timestamptz + m * interval '1 minute', $2, 1000 + 10*m, 0
	          FROM generate_series($3::int, $3::int + 29) m`, d0, tag, g1)
	g2 := g1 + 29 + 8*1440
	e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality)
	        SELECT $1::timestamptz + m * interval '1 minute', $2, 1000 + 10*m, 0
	          FROM generate_series($3::int, $3::int + 29) m`, d0, tag, g2)
}

// The tag function in pieces of one day (the late-data job) equals the all-tags function, with a gap of over 24 hours
// (spread) and a gap of over 7 days (unallocated), for a plain and for a second meter.
func TestComputeEnergyTagEqualsAllTagsLongGaps(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	d0 := lateStart()
	tags := []int{e.tag("a", `{}`), e.tag("b", `{}`)}
	for _, tag := range tags {
		longGapReadings(e, d0, tag)
	}
	end := d0.Add(11 * 24 * time.Hour)
	e.exec(`SELECT ems_compute_energy($1, $2)`, d0, end)
	want := e.dump()
	var un, spread int
	e.one(&un, `SELECT count(*)::int FROM energy_unallocated`)
	e.one(&spread, `SELECT count(*)::int FROM energy_1m WHERE span_minutes = 1 AND status = 1`)
	if un != 2 || spread != 2*(25*60) {
		t.Fatalf("setup: %d unallocated rows, %d spread rows", un, spread)
	}
	e.exec(`DELETE FROM energy_1m`)
	e.exec(`DELETE FROM energy_unallocated`)
	for _, tag := range tags {
		for d := d0; d.Before(end); d = d.Add(24 * time.Hour) {
			e.exec(`SELECT ems_compute_energy_tag($1, $2, $3)`, tag, d, minTime(d.Add(24*time.Hour), end))
		}
	}
	if got := e.dump(); got != want || got == "" {
		t.Fatalf("tag function %s != all-tags function %s", got, want)
	}
}

func (e *env) unalloc(tag int) (rows int, prev string, delta string) {
	e.t.Helper()
	e.one(&rows, `SELECT count(*)::int FROM energy_unallocated WHERE tag_id = $1`, tag)
	if rows == 1 {
		e.one(&prev, `SELECT prev_value::text FROM energy_unallocated WHERE tag_id = $1`, tag)
		e.one(&delta, `SELECT delta::text FROM energy_unallocated WHERE tag_id = $1`, tag)
	}
	return
}

// A late reading inside a gap of over 7 days: the late-data job recounts the meter and the unallocated row follows
// the new gap (no second row, the old one is gone); a second late reading that makes both gaps short removes it.
func TestUnallocatedFollowsLateRecount(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	d0 := lateStart()
	tag := e.tag("a", `{}`)
	other := e.tag("other", `{}`)
	longGapReadings(e, d0, other)
	longGapReadings(e, d0, tag)
	e.job()
	// minute of the last reading before the 8-day gap and of the first one after it
	last := 59 + 25*60 + 29
	next := last + 8*1440
	if n, prev, delta := e.unalloc(tag); n != 1 || prev != fmt.Sprint(1000+10*last) || delta != fmt.Sprint(10*8*1440) {
		t.Fatalf("first run: %d rows, prev %s, delta %s", n, prev, delta)
	}
	otherBefore := e.md5Rows(q1m, other)
	// a late reading 12 hours into the gap: the gap before it is 12 h (spread), the one after it 7.5 days (unallocated)
	m1 := last + 12*60
	e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality) VALUES ($1, $2, $3, 0)`,
		d0.Add(time.Duration(m1)*time.Minute), tag, 1000+10*m1)
	e.job()
	if n, prev, delta := e.unalloc(tag); n != 1 || prev != fmt.Sprint(1000+10*m1) || delta != fmt.Sprint(10*(next-m1)) {
		t.Fatalf("after first late reading: %d rows, prev %s, delta %s", n, prev, delta)
	}
	// a second one 5 days after the first: both gaps are now under 7 days, so nothing is unallocated
	m2 := m1 + 5*1440
	e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality) VALUES ($1, $2, $3, 0)`,
		d0.Add(time.Duration(m2)*time.Minute), tag, 1000+10*m2)
	e.job()
	if n, _, _ := e.unalloc(tag); n != 0 {
		t.Fatalf("after second late reading: %d unallocated rows, want 0", n)
	}
	// every counter unit between the first and the last reading is in a bucket (none lost, none counted twice)
	var sum string
	e.one(&sum, `SELECT sum(delta)::text FROM energy_1m WHERE tag_id = $1 AND status IN (0,1,3)`, tag)
	if want := fmt.Sprint(10 * (next + 29)); sum != want {
		t.Fatalf("energy in buckets %s, want %s", sum, want)
	}
	var multi int
	e.one(&multi, `SELECT count(*)::int FROM energy_1m WHERE tag_id = $1 AND span_minutes > 1`, tag)
	if multi != 0 {
		t.Fatalf("%d leftover multi-minute rows", multi)
	}
	if got := e.md5Rows(q1m, other); got != otherBefore {
		t.Fatal("another meter's rows were rewritten")
	}
	if n, _, _ := e.unalloc(other); n != 1 {
		t.Fatalf("another meter's unallocated rows %d, want 1", n)
	}
}

// The down file must not race the energy jobs: it carries the pause-jobs marker (apply-migrations pauses the jobs)
// and takes the lock of the calculation, so a run cannot write spread rows during the collapse.
func TestDownFileQuiescesJobs(t *testing.T) {
	dir, err := pgtest.FindMigrationsDir()
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(filepath.Join(dir, fmt.Sprintf("%04d_gap_energy_spread.down.sql", spreadMigration(t))))
	if err != nil {
		t.Fatal(err)
	}
	s := string(b)
	if !regexp.MustCompile(`(?m)^-- ems:pause-jobs`).MatchString(s) || !strings.Contains(s, "pg_advisory_xact_lock(297650028545)") {
		t.Fatal("down file lacks the pause-jobs marker or the calculation lock")
	}
}

// A run whose window starts inside a gap that is already stored leaves the rows as they are (same rows, only the part
// the window owns is written again), and writes far fewer rows than the gap holds.
func TestRunFromInsideStoredGapChangesNothing(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	tag, b := e.gapOf(3*24*time.Hour, 4_320_000) // 3 days: 4,320 minutes
	want := e.dump()
	for _, from := range []time.Duration{24 * time.Hour, 70 * time.Hour, 71*time.Hour + 59*time.Minute} {
		var n int
		e.one(&n, `SELECT ems_compute_energy($1, $2)`, b.Add(from), b.Add(3*24*time.Hour+time.Hour))
		if got := e.dump(); got != want {
			t.Fatalf("window from +%v changed the rows", from)
		}
		own := int((3*24*time.Hour+time.Hour-from)/time.Minute) + 2 // the window's own minutes, never all 4,320 of the gap
		if n > own {
			t.Fatalf("window from +%v wrote %d rows", from, n)
		}
	}
	var rows int
	e.one(&rows, `SELECT count(*)::int FROM energy_1m WHERE tag_id = $1 AND span_minutes = 1 AND status = 1`, tag)
	if rows != 3*1440 {
		t.Fatalf("spread rows %d", rows)
	}
}

// The end reading of a stored gap is edited (same timestamp, new value): a run that starts inside the gap must not keep
// the old spread of the minutes before its window; the result equals a run from scratch.
func TestRunInsideGapAfterEndReadingEdited(t *testing.T) {
	setup := func() (*env, int, time.Time) {
		e := newEnv(t)
		e.spreadOn()
		tag, b := e.gapOf(3*24*time.Hour, 4_320_000)
		return e, tag, b
	}
	e, tag, b := setup()
	e.exec(`UPDATE counter_reading SET value = value + 777 WHERE tag_id = $1 AND time = $2`, tag, b.Add(10*time.Second+3*24*time.Hour))
	e.compute(b.Add(50*time.Hour), b.Add(3*24*time.Hour+time.Hour))
	got := e.dump()
	var sum string
	e.one(&sum, `SELECT sum(delta)::text FROM energy_1m WHERE tag_id = $1`, tag)

	f, ftag, fb := setup()
	f.exec(`UPDATE counter_reading SET value = value + 777 WHERE tag_id = $1 AND time = $2`, ftag, fb.Add(10*time.Second+3*24*time.Hour))
	f.exec(`DELETE FROM energy_1m`)
	f.compute(fb, fb.Add(3*24*time.Hour+time.Hour))
	if want := f.dump(); got != want {
		t.Fatalf("rows differ from a run from scratch")
	}
	if sum != "4320777" {
		t.Fatalf("energy %s, want 4320777", sum)
	}
}
