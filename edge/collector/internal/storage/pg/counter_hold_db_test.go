package pg_test

import (
	"context"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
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
	if n := write(); n != 1 {
		t.Fatalf("stored %d, want only the other counter", n)
	}

	// What the correction command does to the tag row.
	if _, err := conn.Exec(ctx, `UPDATE tag SET unit = meta->>'pending_unit',
		meta = (meta - 'pending_unit' - 'pending_factor') || jsonb_build_object('counter_factor', meta->>'pending_factor')
		WHERE key = 'e_act_del'`); err != nil {
		t.Fatal(err)
	}
	if n := write(); n != 2 { // released without a restart
		t.Fatalf("stored %d after correction", n)
	}
	sync(unitSpec("Wh", "1000"))
	if count(t, conn, tagRow, "Wh", "1000", "") != 1 || events() != 1 {
		t.Fatal("a corrected counter must not be held again")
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
