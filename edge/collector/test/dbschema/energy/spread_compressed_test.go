package energy_test

import (
	"testing"
	"time"
)

// Gap spread on a database with compressed energy_1m chunks and the DEFAULT TimescaleDB decompression limit
// (timescaledb.max_tuples_decompressed_per_dml_transaction = 100000, an owner setting that is never changed here).
// A delete without constant bounds would decompress all of energy_1m and fail every run (SQLSTATE 53400), so this
// test runs every kind of call the jobs make.
func TestSpreadWithCompressedChunksAndDefaultLimit(t *testing.T) {
	e := newEnv(t)
	var lim string
	e.one(&lim, `SHOW timescaledb.max_tuples_decompressed_per_dml_transaction`)
	if lim != "100000" {
		t.Fatalf("decompression limit is %s, this test needs the default 100000", lim)
	}
	now := time.Now().UTC().Truncate(time.Minute)
	var tags []int
	for i := 0; i < 9; i++ {
		tags = append(tags, e.tag("full"+string(rune('a'+i)), `{}`))
	}
	old := now.Add(-25 * 24 * time.Hour) // an old gap of 60 minutes on the first meter, inside compressed chunks
	for i, tg := range tags {
		e.exec(`INSERT INTO counter_reading(time,tag_id,value,quality)
SELECT t + interval '10 seconds', $1, 1000000 + i*10, 0
  FROM generate_series($2::timestamptz, $3::timestamptz, interval '1 minute') WITH ORDINALITY s(t,i)
 WHERE $4 <> 0 OR t < $5 OR t >= $5 + interval '61 minutes'`,
			tg, now.Add(-35*24*time.Hour), now.Add(-time.Minute), i, old)
	}
	e.spreadOn()
	e.compute(now.Add(-36*24*time.Hour), now)
	e.exec(`SELECT compress_chunk(c, if_not_compressed => true) FROM show_chunks('energy_1m', older_than => interval '7 days') c`)
	var compressed int
	e.one(&compressed, `SELECT count(*)::int FROM timescaledb_information.chunks WHERE hypertable_name='energy_1m' AND is_compressed`)
	if compressed == 0 {
		t.Fatal("no compressed chunk, the test would prove nothing")
	}
	oldGapSum := func() (int, int64) {
		var n int
		var s int64
		e.one(&n, `SELECT count(*)::int FROM energy_1m WHERE tag_id=$1 AND status=1`, tags[0])
		e.one(&s, `SELECT coalesce(sum(delta),0)::bigint FROM energy_1m WHERE tag_id=$1 AND status=1`, tags[0])
		return n, s
	}
	n0, sum0 := oldGapSum()
	if n0 != 62 || sum0 != 62*10 {
		// 61 missing readings make a gap of 62 slots with 62 counter steps of 10
		t.Fatalf("old gap before: %d rows, sum %d", n0, sum0)
	}

	// 1. a normal recent run (what the 5-minute job does)
	e.compute(now.Add(-2*time.Hour), now)
	// 2. an empty future window
	e.compute(now.Add(time.Hour), now.Add(2*time.Hour))
	// 3. a run with a new gap in the recent data: readings of 60 to 50 minutes ago removed on one meter
	e.exec(`DELETE FROM counter_reading WHERE tag_id=$1 AND time >= $2 AND time < $3`, tags[1], now.Add(-60*time.Minute), now.Add(-50*time.Minute))
	e.compute(now.Add(-2*time.Hour), now)
	var recentGap int
	e.one(&recentGap, `SELECT count(*)::int FROM energy_1m WHERE tag_id=$1 AND status=1 AND bucket >= $2`, tags[1], now.Add(-2*time.Hour))
	if recentGap != 11 {
		t.Fatalf("recent gap rows %d", recentGap)
	}
	// 4. the daily job, 8 days back
	e.compute(now.Add(-8*24*time.Hour), now)
	// 5. switch off over the old compressed gap: one row again with the same total, no leftover minutes
	e.exec(`UPDATE ems_gap_spread_setting SET enabled = false`)
	e.compute(old.Add(-time.Hour), old.Add(3*time.Hour))
	if n, sum := oldGapSum(); n != 1 || sum != sum0 {
		t.Fatalf("old gap after switch off: %d rows, sum %d (was %d)", n, sum, sum0)
	}
	// and back on over a window that starts inside the gap
	e.exec(`UPDATE ems_gap_spread_setting SET enabled = true`)
	e.compute(old.Add(30*time.Minute), old.Add(3*time.Hour))
	if n, sum := oldGapSum(); n != 62 || sum != sum0 {
		t.Fatalf("old gap after switch on: %d rows, sum %d (was %d)", n, sum, sum0)
	}
}
