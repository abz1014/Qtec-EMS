package pg_test

import (
	"bytes"
	"context"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
)

// unitSpec is one meter with two counters; e_act_del has the given stored unit
// and factor meta.
func unitSpec(unit, factor string) storage.SyncSpec {
	sp := spec("mtr-10")
	meta := map[string]any{"register": 1}
	if factor != "" {
		meta["counter_factor"] = factor
	}
	sp.Devices[0].Tags = []storage.TagSpec{
		{Key: "e_act_del", Unit: unit, IsCounter: true, Meta: meta},
		{Key: "e_act_rec", Unit: "Wh", IsCounter: true},
	}
	return sp
}

// A meter with history whose stored unit changes is held on that counter only,
// until the correction command has updated the tag row.
func TestSyncHoldsCounterWithHistoryWhenUnitChanges(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	var logged bytes.Buffer
	s.SetLogger(slog.New(slog.NewTextHandler(&logged, nil)))
	sync := func(sp storage.SyncSpec) {
		t.Helper()
		if err := s.Sync(ctx, sp); err != nil {
			t.Fatal(err)
		}
	}
	at := model.Now().Add(-time.Hour)
	write := func() int64 {
		t.Helper()
		at = at.Add(time.Minute)
		r, err := s.Write(ctx, model.Batch{Counters: []model.CounterReading{
			{Time: at, DeviceID: "mtr-10", TagKey: "e_act_del", Value: i64(1)},
			{Time: at, DeviceID: "mtr-10", TagKey: "e_act_rec", Value: i64(1)},
		}}, storage.PathLive)
		if err != nil {
			t.Fatal(err)
		}
		if r.Counters+int64(r.Held) != 2 {
			t.Fatalf("stored %d, held %d", r.Counters, r.Held)
		}
		return r.Counters
	}
	const tagRow = `SELECT count(*) FROM tag WHERE key = 'e_act_del' AND unit = $1
		AND COALESCE(meta->>'counter_factor','') = $2 AND COALESCE(meta->>'pending_factor','') = $3`
	events := func() int { return count(t, conn, `SELECT count(*) FROM event WHERE kind = 'config_error'`) }

	// History as saved before the conversion existed: raw kWh.
	sync(unitSpec("kWh", ""))
	if n := write(); n != 2 {
		t.Fatalf("stored %d", n)
	}

	sync(unitSpec("Wh", "1000"))
	sync(unitSpec("Wh", "1000"))
	if count(t, conn, tagRow, "kWh", "", "1000") != 1 {
		t.Fatal("held tag must keep its saved unit and carry the pending factor")
	}
	if events() != 1 {
		t.Fatalf("events %d, want one per hold", events())
	}
	if count(t, conn, `SELECT count(*) FROM event WHERE detail->>'message' =
		'Meter mtr-10: energy counter e_act_del is not being saved because its unit or scale changed. An administrator must run the unit correction.'
		AND device_id = 'mtr-10' AND detail->>'saved_unit' = 'kWh' AND detail->>'new_unit' = 'Wh'`) != 1 {
		t.Fatal("event message missing")
	}
	for _, part := range []string{"level=ERROR", "counter held", "device=mtr-10", "tag=e_act_del", "saved_unit=kWh", "new_unit=Wh", "new_factor=1000"} {
		if !strings.Contains(logged.String(), part) {
			t.Fatalf("hold log misses %q: %s", part, logged.String())
		}
	}
	changed, err := s.ChangedCounters(ctx, unitSpec("Wh", "1000"))
	if err != nil || len(changed) != 1 || !changed[quality.Key{Device: "mtr-10", Tag: "e_act_del"}] {
		t.Fatalf("changed counters %v err %v", changed, err)
	}
	if n := write(); n != 1 {
		t.Fatalf("stored %d, want only the other counter", n)
	}

	// A rollover size that arrives with the change is kept pending too.
	withBits := unitSpec("Wh", "1000")
	withBits.Devices[0].Tags[0].Meta["rollover_modulus"] = "4294967296000"
	sync(withBits)
	if count(t, conn, `SELECT count(*) FROM tag WHERE meta->>'pending_rollover_modulus' = '4294967296000' AND NOT meta ? 'rollover_modulus'`) != 1 {
		t.Fatal("pending rollover modulus missing")
	}
	sync(unitSpec("Wh", "1000"))
	if count(t, conn, `SELECT count(*) FROM tag WHERE meta ? 'pending_rollover_modulus'`) != 0 {
		t.Fatal("pending rollover modulus must go with the template's rollover_bits")
	}
	sync(withBits)

	// What the correction command does to the tag row.
	if _, err := conn.Exec(ctx, `UPDATE tag SET unit = meta->>'pending_unit',
		meta = (meta - 'pending_unit' - 'pending_factor' - 'pending_rollover_modulus' - 'rollover_modulus')
		  || jsonb_build_object('counter_factor', meta->>'pending_factor')
		  || jsonb_strip_nulls(jsonb_build_object('rollover_modulus', meta->>'pending_rollover_modulus'))
		WHERE key = 'e_act_del'`); err != nil {
		t.Fatal(err)
	}
	if n := write(); n != 2 { // released without a restart
		t.Fatalf("stored %d after correction", n)
	}
	if changed, err := s.ChangedCounters(ctx, unitSpec("Wh", "1000")); err != nil || len(changed) != 0 {
		t.Fatalf("released counter still changed: %v %v", changed, err)
	}
	// Saved Wh with factor 1000: a difference in the factor alone, or in the unit alone, is a change.
	for _, sp := range []storage.SyncSpec{unitSpec("Wh", "100"), unitSpec("VAh", "1000")} {
		if changed, err := s.ChangedCounters(ctx, sp); err != nil || len(changed) != 1 {
			t.Fatalf("%s %v: changed counters %v err %v", sp.Devices[0].Tags[0].Unit, sp.Devices[0].Tags[0].Meta, changed, err)
		}
	}
	sync(withBits)
	evBefore := events()
	if count(t, conn, tagRow, "Wh", "1000", "") != 1 || evBefore != 4 {
		t.Fatalf("a corrected counter must not be held again (%d events)", evBefore)
	}

	// A scale change with the same unit is held too.
	sync(unitSpec("Wh", "100"))
	if count(t, conn, tagRow, "Wh", "1000", "100") != 1 || write() != 1 {
		t.Fatal("a changed factor must be held")
	}
	// Putting the template back releases it.
	sync(unitSpec("Wh", "1000"))
	if count(t, conn, tagRow, "Wh", "1000", "") != 1 || write() != 2 {
		t.Fatal("reverting the template must release the counter")
	}
}

func TestSyncDoesNotHoldWithoutHistory(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	for _, sp := range []storage.SyncSpec{unitSpec("kWh", ""), unitSpec("Wh", "1000")} {
		if err := s.Sync(ctx, sp); err != nil {
			t.Fatal(err)
		}
	}
	if count(t, conn, `SELECT count(*) FROM tag WHERE key = 'e_act_del' AND unit = 'Wh' AND NOT meta ? 'pending_unit'`) != 1 {
		t.Fatal("a counter with no saved readings takes the new unit at once")
	}
}

func held(t *testing.T, conn *pgx.Conn) int {
	t.Helper()
	return count(t, conn, `SELECT count(*) FROM tag WHERE meta ? 'pending_unit'`)
}

// What counts as a change, and what counts as history.
func TestSyncHoldEdges(t *testing.T) {
	for _, c := range []struct {
		name, savedUnit, newUnit, factor string
		history                          string
		want                             int
	}{
		{"another spelling of the same unit", "varh", "VARh", "", "reading", 0},
		{"saved kWh, now read in Wh", "kWh", "Wh", "", "reading", 1},
		{"only readings without a number", "kWh", "Wh", "1000", "null", 0},
		{"history only in the daily energy", "kWh", "Wh", "1000", "energy", 1},
	} {
		t.Run(c.name, func(t *testing.T) {
			s, conn := newStore(t)
			ctx := context.Background()
			if err := s.Sync(ctx, unitSpec(c.savedUnit, "")); err != nil {
				t.Fatal(err)
			}
			at := model.Now().Add(-time.Hour)
			r := model.CounterReading{Time: at, DeviceID: "mtr-10", TagKey: "e_act_del", Value: i64(5)}
			switch c.history {
			case "null":
				r.Value, r.Quality = nil, model.QualityBadValue
				fallthrough
			case "reading":
				if _, err := s.Write(ctx, model.Batch{Counters: []model.CounterReading{r}}, storage.PathLive); err != nil {
					t.Fatal(err)
				}
			case "energy":
				if _, err := conn.Exec(ctx, `INSERT INTO energy_1m (bucket, tag_id, delta, span_minutes, status)
					SELECT date_trunc('minute', $1::timestamptz), id, 5, 1, 0 FROM tag WHERE key = 'e_act_del'`, at); err != nil {
					t.Fatal(err)
				}
			}
			if err := s.Sync(ctx, unitSpec(c.newUnit, c.factor)); err != nil {
				t.Fatal(err)
			}
			if got := held(t, conn); got != c.want {
				t.Fatalf("held = %d, want %d", got, c.want)
			}
		})
	}
}

// The template is put back and the collector restarted while the unit correction
// is writing: the sync waits for it and holds the counter. Without the wait it
// would label the corrected history with the old factor.
func TestSyncWaitsForARunningUnitCorrection(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	if err := s.Sync(ctx, unitSpec("Wh", "1000")); err != nil {
		t.Fatal(err)
	}
	at := model.Now().Add(-time.Hour)
	if _, err := s.Write(ctx, model.Batch{Counters: []model.CounterReading{
		{Time: at, DeviceID: "mtr-10", TagKey: "e_act_del", Value: i64(1)},
	}}, storage.PathLive); err != nil {
		t.Fatal(err)
	}
	if err := s.Sync(ctx, unitSpec("Wh", "")); err != nil {
		t.Fatal(err)
	}

	tx, err := conn.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	// what the correction does to the tag row, not yet committed
	if _, err := tx.Exec(ctx, `UPDATE tag SET meta = meta - 'pending_unit' - 'pending_factor' - 'counter_factor'
		WHERE key = 'e_act_del'`); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- s.Sync(ctx, unitSpec("Wh", "1000")) }()
	select {
	case err := <-done:
		t.Fatalf("the sync did not wait for the correction: %v", err)
	case <-time.After(time.Second):
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if count(t, conn, `SELECT count(*) FROM tag WHERE key = 'e_act_del' AND unit = 'Wh'
		AND NOT meta ? 'counter_factor' AND meta->>'pending_unit' = 'Wh' AND meta->>'pending_factor' = '1000'`) != 1 {
		t.Fatal("the counter must be held again, keeping the corrected factor")
	}
}
