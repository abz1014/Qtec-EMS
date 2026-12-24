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
	// a bucket ahead of the database clock is not taken
	write(storage.PathLive, row("mtr-10", time.Now().UTC().Add(24*time.Hour).Truncate(time.Minute), 10))
	want("mtr-10", base.Add(10*time.Minute))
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
