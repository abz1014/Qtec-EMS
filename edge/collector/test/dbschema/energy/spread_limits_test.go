package energy_test

import (
	"fmt"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

// Owner answer 172: gaps up to and including 7 days are spread (the screens warn above 24 h); a gap over 7 days is
// not spread and its energy goes to energy_unallocated, into no minute, hour or day. Answer 178: a gap in which the
// counter did not move is a measured zero.

func (e *env) gapOf(d time.Duration, delta int64) (tag int, b time.Time) {
	tag = e.tag("energy_wh", `{}`)
	b = time.Date(2025, 3, 1, 10, 0, 0, 0, karachi)
	e.reading(tag, b, 10*time.Second, 1_000_000)
	e.reading(tag, b, 10*time.Second+d, 1_000_000+delta)
	e.compute(b, b.Add(d+time.Hour))
	return tag, b
}

func (e *env) count(sql string, args ...any) (n int) {
	e.t.Helper()
	e.one(&n, sql, args...)
	return n
}

func TestSpreadLimitsAt24HoursAnd7Days(t *testing.T) {
	cases := []struct {
		name       string
		gap        time.Duration
		wantRows   int // energy_1m rows; 0 when unallocated
		unallocRow int
	}{
		{"exactly 24 h", 24 * time.Hour, 1440, 0},
		{"24 h and 1 min", 24*time.Hour + time.Minute, 1441, 0},
		{"exactly 7 days", 7 * 24 * time.Hour, 7 * 1440, 0},
		{"7 days and 1 min", 7*24*time.Hour + time.Minute, 0, 1},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newEnv(t)
			e.spreadOn()
			delta := int64(c.gap / time.Minute * 10) // 10 units a minute: exact
			tag, b := e.gapOf(c.gap, delta)
			if n := e.count(`SELECT count(*)::int FROM energy_1m WHERE tag_id=$1`, tag); n != c.wantRows {
				t.Fatalf("energy_1m rows %d, want %d", n, c.wantRows)
			}
			if n := e.count(`SELECT count(*)::int FROM energy_unallocated WHERE tag_id=$1`, tag); n != c.unallocRow {
				t.Fatalf("unallocated rows %d, want %d", n, c.unallocRow)
			}
			var inBuckets string
			e.one(&inBuckets, `SELECT coalesce(sum(delta),0)::text FROM energy_1m WHERE tag_id=$1`, tag)
			var un string
			e.one(&un, `SELECT coalesce(sum(energy),0)::text FROM ems_energy_unallocated(ARRAY[$1::int], $2, $3)`, tag, b, b.Add(c.gap+time.Hour))
			want := fmt.Sprint(delta)
			if c.unallocRow == 1 {
				if inBuckets != "0" || un != want {
					t.Fatalf("in buckets %s, unallocated %s, want 0 and %s", inBuckets, un, want)
				}
				// the period that ends before the gap ends does not show it
				e.one(&un, `SELECT coalesce(sum(energy),0)::text FROM ems_energy_unallocated(ARRAY[$1::int], $2, $3)`, tag, b, b.Add(c.gap-time.Hour))
				if un != "0" {
					t.Fatalf("shown in an earlier period: %s", un)
				}
			} else if inBuckets != want || un != "0" {
				t.Fatalf("in buckets %s, unallocated %s, want %s and 0", inBuckets, un, want)
			}
		})
	}
}

// A gap in which the counter did not move is ONE measured-zero row (status 0, its whole span), at any length.
func TestSpreadZeroGapIsOneMeasuredZeroRow(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	tag, _ := e.gapOf(10*time.Minute, 0)
	rs := e.rows(tag)
	if len(rs) != 1 || rs[0].Status != 0 || rs[0].Span != 10 || !deltaIs(rs[0], "0") {
		t.Fatalf("rows %s", show(rs))
	}
	e2 := newEnv(t)
	e2.spreadOn()
	tag2, _ := e2.gapOf(8*24*time.Hour, 0) // over 7 days with no energy: nothing to leave unallocated
	if n := e2.count(`SELECT count(*)::int FROM energy_unallocated`); n != 0 {
		t.Fatalf("unallocated rows %d", n)
	}
	rs = e2.rows(tag2)
	if len(rs) != 1 || rs[0].Status != 0 || rs[0].Span != 8*1440 {
		t.Fatalf("rows %s", show(rs))
	}
	if n := e2.count(`SELECT count(*)::int FROM energy_zero_stretch WHERE tag_id=$1 AND span_minutes=$2`, tag2, 8*1440); n != 1 {
		t.Fatalf("stretch rows %d", n)
	}
}

// Switch off after a gap went unallocated: single row again, table empty; on again: back to unallocated.
func TestUnallocatedSwitchOffAndOn(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	gap := 8 * 24 * time.Hour
	tag, b := e.gapOf(gap, 800_000)
	e.exec(`UPDATE ems_gap_spread_setting SET enabled = false`)
	e.compute(b.Add(24*time.Hour), b.Add(gap+time.Hour)) // window starts inside the gap
	rs := e.rows(tag)
	if len(rs) != 1 || rs[0].Status != 1 || !deltaIs(rs[0], "800000") || rs[0].Span != 8*1440 {
		t.Fatalf("off: %s", show(rs))
	}
	if n := e.count(`SELECT count(*)::int FROM energy_unallocated`); n != 0 {
		t.Fatalf("off: unallocated %d", n)
	}
	e.exec(`UPDATE ems_gap_spread_setting SET enabled = true`)
	e.compute(b.Add(24*time.Hour), b.Add(gap+time.Hour))
	if n := e.count(`SELECT count(*)::int FROM energy_1m WHERE tag_id=$1`, tag); n != 0 {
		t.Fatalf("on again: energy_1m rows %d", n)
	}
	if n := e.count(`SELECT count(*)::int FROM energy_unallocated`); n != 1 {
		t.Fatalf("on again: unallocated %d", n)
	}
}

// A reading back-inserted inside the gap makes two shorter gaps: nothing stays unallocated, the total is exact.
func TestUnallocatedBackfillSplitsGap(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	gap := 8 * 24 * time.Hour
	tag, b := e.gapOf(gap, 800_000)
	e.reading(tag, b, 10*time.Second+4*24*time.Hour, 1_400_000)
	e.compute(b, b.Add(gap+time.Hour))
	if n := e.count(`SELECT count(*)::int FROM energy_unallocated`); n != 0 {
		t.Fatalf("unallocated %d", n)
	}
	n, sum := e.gapTotal(tag)
	if n != 8*1440 || sum != 800_000 {
		t.Fatalf("%d rows, sum %d", n, sum)
	}
}

// Down puts an unallocated gap back as the single row of before.
func TestUnallocatedDownRestoresSingleRow(t *testing.T) {
	e := newEnv(t)
	e.spreadOn()
	tag, b := e.gapOf(8*24*time.Hour, 800_000)
	pgtest.DownFrom(e.ctx, t, e.conn, spreadMigration(t))
	rs := e.rows(tag)
	if len(rs) != 1 || rs[0].Status != 1 || !deltaIs(rs[0], "800000") || !rs[0].Bucket.Equal(b.Add(0)) {
		t.Fatalf("after down: %s", show(rs))
	}
}
