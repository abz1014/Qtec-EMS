package pg_test

import (
	"context"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
)

// F-17 (owner answer B1): device_last_good follows stored readings, only forward, good quality only.
func TestWriteKeepsLastGoodReading(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	if err := s.Sync(ctx, spec("mtr-10", "mtr-11")); err != nil {
		t.Fatal(err)
	}
	base := time.Date(2025, 3, 10, 10, 0, 0, 0, time.UTC)
	row := func(dev string, at time.Time, good int32) model.Aggregate {
		a := model.Aggregate{Bucket: at, DeviceID: dev, TagKey: "p_total", NTotal: 10, NGood: good, Quality: model.QualityCommFail}
		if good > 0 {
			a.Avg, a.Min, a.Max, a.Quality = f64(5), f64(4), f64(6), model.QualityGood
		}
		return a
	}
	write := func(path storage.Path, rows ...model.Aggregate) {
		t.Helper()
		if _, err := s.Write(ctx, model.Batch{Aggregates: rows}, path); err != nil {
			t.Fatal(err)
		}
	}
	want := func(dev string, at time.Time) {
		t.Helper()
		var got time.Time
		if err := conn.QueryRow(ctx, `SELECT last_good_at FROM device_last_good WHERE device_id = $1`, dev).Scan(&got); err != nil {
			t.Fatalf("%s: %v", dev, err)
		}
		if !got.Equal(at) {
			t.Fatalf("%s: last good = %v, want %v", dev, got.UTC(), at)
		}
	}

	// bad quality only: nothing is stored (a meter that never reported has no row)
	write(storage.PathLive, row("mtr-10", base, 0))
	if n := count(t, conn, `SELECT count(*) FROM device_last_good`); n != 0 {
		t.Fatalf("bad readings must not count, got %d rows", n)
	}
	write(storage.PathLive, row("mtr-10", base.Add(5*time.Minute), 10), row("mtr-10", base.Add(4*time.Minute), 10))
	want("mtr-10", base.Add(5*time.Minute))
	// a late (replayed) reading and a newer bad one do not move it
	write(storage.PathBackfill, row("mtr-10", base.Add(time.Minute), 10))
	write(storage.PathLive, row("mtr-10", base.Add(9*time.Minute), 0))
	want("mtr-10", base.Add(5*time.Minute))
	// a newer good one does; each meter has its own value
	write(storage.PathLive, row("mtr-10", base.Add(10*time.Minute), 1), row("mtr-11", base.Add(2*time.Minute), 10))
	want("mtr-10", base.Add(10*time.Minute))
	want("mtr-11", base.Add(2*time.Minute))
	// a newer reading that arrives through the outage buffer moves it
	write(storage.PathBackfill, row("mtr-10", base.Add(20*time.Minute), 10))
	want("mtr-10", base.Add(20*time.Minute))
	// neither a counter tag nor a key the meter has no tag for counts
	other := row("mtr-10", base.Add(30*time.Minute), 10)
	other.TagKey = "e_act_del"
	unknown := row("mtr-10", base.Add(31*time.Minute), 10)
	unknown.TagKey = "no_such_tag"
	write(storage.PathLive, other, unknown)
	want("mtr-10", base.Add(20*time.Minute))
}

// A collector clock ahead of the database clock, and a value left in the future by one.
func TestWriteLastGoodWithAFastClock(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	if err := s.Sync(ctx, spec("mtr-10")); err != nil {
		t.Fatal(err)
	}
	dbMinute := func() (m time.Time) {
		t.Helper()
		if err := conn.QueryRow(ctx, `SELECT date_trunc('minute', now())`).Scan(&m); err != nil {
			t.Fatal(err)
		}
		return
	}
	stored := func() (at time.Time) {
		t.Helper()
		if err := conn.QueryRow(ctx, `SELECT last_good_at FROM device_last_good WHERE device_id = 'mtr-10'`).Scan(&at); err != nil {
			t.Fatal(err)
		}
		return
	}
	ahead := time.Now().UTC().Add(365 * 24 * time.Hour).Truncate(time.Minute)

	// replayed: left out
	if _, err := s.Write(ctx, aggBatch(ahead, "mtr-10"), storage.PathBackfill); err != nil {
		t.Fatal(err)
	}
	if n := count(t, conn, `SELECT count(*) FROM device_last_good`); n != 0 {
		t.Fatalf("a replayed future bucket was stored (%d rows)", n)
	}
	// live: stored as the database's current minute
	before := dbMinute()
	if _, err := s.Write(ctx, aggBatch(ahead.Add(time.Minute), "mtr-10"), storage.PathLive); err != nil {
		t.Fatal(err)
	}
	if at := stored(); at.Before(before) || at.After(dbMinute()) {
		t.Fatalf("live future bucket stored as %v, want the database minute %v", at.UTC(), before.UTC())
	}
	// a value already in the future is replaced by the next good reading, although that one is older
	if _, err := conn.Exec(ctx, `UPDATE device_last_good SET last_good_at = now() + INTERVAL '1 year'`); err != nil {
		t.Fatal(err)
	}
	real := time.Date(2025, 3, 10, 10, 0, 0, 0, time.UTC)
	if _, err := s.Write(ctx, aggBatch(real, "mtr-10"), storage.PathLive); err != nil {
		t.Fatal(err)
	}
	if at := stored(); !at.Equal(real) {
		t.Fatalf("a future value was kept: %v", at.UTC())
	}
}

// A lock on device_last_good must not stop the writer: the readings are stored and the extra statement gives up.
func TestWriteNotBlockedByLockedLastGood(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	if err := s.Sync(ctx, spec("mtr-10")); err != nil {
		t.Fatal(err)
	}
	tx, err := conn.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if _, err := tx.Exec(ctx, `LOCK TABLE device_last_good IN ACCESS EXCLUSIVE MODE`); err != nil {
		t.Fatal(err)
	}
	limited, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	start := time.Now()
	r, err := s.Write(limited, aggBatch(time.Date(2025, 3, 10, 10, 0, 0, 0, time.UTC), "mtr-10"), storage.PathLive)
	if took := time.Since(start); err != nil || r.Aggregates != 2 || took > 20*time.Second {
		t.Fatalf("write under lock: %+v, %v, took %v", r, err, took)
	}
}

// The readings are kept even when the last-good value cannot be written (a database without migration 0026).
func TestWriteSurvivesMissingLastGoodTable(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	if err := s.Sync(ctx, spec("mtr-10")); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.Exec(ctx, `DROP TABLE device_last_good`); err != nil {
		t.Fatal(err)
	}
	r, err := s.Write(ctx, aggBatch(time.Date(2025, 3, 10, 10, 0, 0, 0, time.UTC), "mtr-10"), storage.PathLive)
	if err != nil || r.Aggregates != 2 || count(t, conn, `SELECT count(*) FROM sample_1m`) != 2 {
		t.Fatalf("readings lost: %+v, %v", r, err)
	}
}
