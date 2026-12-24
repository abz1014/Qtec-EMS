package pg_test

import (
	"bytes"
	"context"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage/pg"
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

// captureLog collects what the store logs during a test.
func captureLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })
	return &buf
}

// A lock on device_last_good must not stop the writer: the readings are stored, the extra statement gives up once,
// later batches skip it without waiting, and it runs again after the pause.
func TestWriteNotBlockedByLockedLastGood(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	if err := s.Sync(ctx, spec("mtr-10")); err != nil {
		t.Fatal(err)
	}
	const pause = 3 * time.Second
	t.Cleanup(pg.SetLastGoodPause(pause))
	logged := captureLog(t)
	tx, err := conn.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if _, err := tx.Exec(ctx, `LOCK TABLE device_last_good IN ACCESS EXCLUSIVE MODE`); err != nil {
		t.Fatal(err)
	}
	base := time.Date(2025, 3, 10, 10, 0, 0, 0, time.UTC)
	write := func(minute int) time.Duration {
		t.Helper()
		limited, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		start := time.Now()
		r, err := s.Write(limited, aggBatch(base.Add(time.Duration(minute)*time.Minute), "mtr-10"), storage.PathLive)
		if err != nil || r.Aggregates != 2 {
			t.Fatalf("write %d: %+v, %v", minute, r, err)
		}
		return time.Since(start)
	}
	warnings := func() int { return strings.Count(logged.String(), lastGoodWarning) }

	if took := write(0); took < 4*time.Second || took > 20*time.Second {
		t.Fatalf("first write under lock took %v, want the 5 s limit", took)
	}
	for m := 1; m <= 2; m++ {
		if took := write(m); took > 2*time.Second {
			t.Fatalf("write %d waited again: %v", m, took)
		}
	}
	// after the pause it is tried again; still locked, so it waits once more and is not logged twice
	time.Sleep(pause)
	if took := write(3); took < 4*time.Second {
		t.Fatalf("the update was not retried after the pause: %v", took)
	}
	if n := warnings(); n != 1 {
		t.Fatalf("%d warnings for one outage, want 1:\n%s", n, logged.String())
	}

	if err := tx.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	time.Sleep(pause)
	write(4)
	var at time.Time
	if err := conn.QueryRow(ctx, `SELECT last_good_at FROM device_last_good WHERE device_id = 'mtr-10'`).Scan(&at); err != nil {
		t.Fatal(err)
	}
	if want := base.Add(4 * time.Minute); !at.Equal(want) {
		t.Fatalf("after the lock: last good = %v, want %v", at.UTC(), want)
	}
	if n := strings.Count(logged.String(), lastGoodRecovered); n != 1 {
		t.Fatalf("%d recovery lines, want 1:\n%s", n, logged.String())
	}

	// a new outage after the recovery is reported again
	again, err := conn.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = again.Rollback(context.Background()) }()
	if _, err := again.Exec(ctx, `LOCK TABLE device_last_good IN ACCESS EXCLUSIVE MODE`); err != nil {
		t.Fatal(err)
	}
	write(5)
	if n := warnings(); n != 2 {
		t.Fatalf("%d warnings after a second lock, want 2:\n%s", n, logged.String())
	}
}

const (
	lastGoodWarning   = "only the 'last seen' time is not updated"
	lastGoodRecovered = "time is updated again"
)

func TestLastGoodPauseIsOneMinute(t *testing.T) {
	if got := pg.LastGoodPause(); got != time.Minute {
		t.Fatalf("pause = %v, want 1m", got)
	}
}

// An error that is neither a timeout nor a missing table (a refused statement) does not pause the update, and is
// reported at most once per pause.
func TestWriteLastGoodOtherErrorDoesNotPause(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	if err := s.Sync(ctx, spec("mtr-10")); err != nil {
		t.Fatal(err)
	}
	const pause = 3 * time.Second
	t.Cleanup(pg.SetLastGoodPause(pause))
	logged := captureLog(t)
	if _, err := conn.Exec(ctx, `ALTER TABLE device_last_good ADD CONSTRAINT refuse CHECK (false) NOT VALID`); err != nil {
		t.Fatal(err)
	}
	base := time.Date(2025, 3, 10, 10, 0, 0, 0, time.UTC)
	write := func(minute int) {
		t.Helper()
		r, err := s.Write(ctx, aggBatch(base.Add(time.Duration(minute)*time.Minute), "mtr-10"), storage.PathLive)
		if err != nil || r.Aggregates != 2 {
			t.Fatalf("write %d: %+v, %v", minute, r, err)
		}
	}
	warnings := func() int { return strings.Count(logged.String(), lastGoodWarning) }
	for m := 0; m < 3; m++ {
		write(m)
	}
	if n := warnings(); n != 1 {
		t.Fatalf("%d warnings for 3 batches, want 1:\n%s", n, logged.String())
	}
	time.Sleep(pause)
	write(3)
	if n := warnings(); n != 2 {
		t.Fatalf("%d warnings after the pause, want 2:\n%s", n, logged.String())
	}
	// not paused: the very next batch writes
	if _, err := conn.Exec(ctx, `ALTER TABLE device_last_good DROP CONSTRAINT refuse`); err != nil {
		t.Fatal(err)
	}
	write(4)
	if n := count(t, conn, `SELECT count(*) FROM device_last_good`); n != 1 {
		t.Fatalf("the next batch did not write: %d rows", n)
	}
	if n := strings.Count(logged.String(), lastGoodRecovered); n != 1 {
		t.Fatalf("%d recovery lines, want 1:\n%s", n, logged.String())
	}
}

// The readings are kept even when the last-good value cannot be written (a database without migration 0026), and
// the missing table is reported once, not for every batch.
func TestWriteSurvivesMissingLastGoodTable(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	if err := s.Sync(ctx, spec("mtr-10")); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.Exec(ctx, `DROP TABLE device_last_good`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pg.SetLastGoodPause(time.Millisecond)) // every batch tries again, so the log is what is tested
	logged := captureLog(t)
	base := time.Date(2025, 3, 10, 10, 0, 0, 0, time.UTC)
	for m := 0; m < 3; m++ {
		r, err := s.Write(ctx, aggBatch(base.Add(time.Duration(m)*time.Minute), "mtr-10"), storage.PathLive)
		if err != nil || r.Aggregates != 2 {
			t.Fatalf("readings lost: %+v, %v", r, err)
		}
		time.Sleep(5 * time.Millisecond)
	}
	if n := count(t, conn, `SELECT count(*) FROM sample_1m`); n != 6 {
		t.Fatalf("sample_1m rows = %d, want 6", n)
	}
	if n := strings.Count(logged.String(), lastGoodWarning); n != 1 {
		t.Fatalf("%d warnings, want 1:\n%s", n, logged.String())
	}
}

// Deleting a meter deletes its stored time with it (ON DELETE CASCADE).
func TestDeletingAMeterDeletesItsLastGood(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	if err := s.Sync(ctx, spec("mtr-10")); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled)
		 SELECT 'gone-1', site_id, 'Gone 1', template, 40, connection, true FROM device WHERE id = 'mtr-10'`,
		`INSERT INTO device_last_good (device_id, last_good_at) VALUES ('gone-1', now())`,
		`DELETE FROM device WHERE id = 'gone-1'`,
	} {
		tag, err := conn.Exec(ctx, q)
		if err != nil {
			t.Fatal(err)
		}
		if tag.RowsAffected() != 1 {
			t.Fatalf("%d rows from %s", tag.RowsAffected(), q)
		}
	}
	if n := count(t, conn, `SELECT count(*) FROM device_last_good WHERE device_id = 'gone-1'`); n != 0 {
		t.Fatalf("the deleted meter kept %d stored time(s)", n)
	}
}
