package buffer

import (
	"context"
	"database/sql"
	"math"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

func userVersion(t *testing.T, b *Buffer) int {
	t.Helper()
	var v int
	if err := b.db.QueryRow(`PRAGMA user_version`).Scan(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestAggregateRoundTrip(t *testing.T) {
	ctx := context.Background()
	b, _ := open(t, 1<<30)
	if v := userVersion(t, b); v != 1 {
		t.Fatalf("new file user_version=%d", v)
	}
	bucket := time.UnixMilli(1700000040000).UTC()
	in := model.Batch{Aggregates: []model.Aggregate{
		{Bucket: bucket, DeviceID: "d", TagKey: "kw", Avg: f64(1.5), Min: f64(-2.25), Max: f64(math.MaxFloat64), NGood: 3, NTotal: 4, Quality: model.QualityGood},
		{Bucket: bucket, DeviceID: "d", TagKey: "kw2", NGood: 0, NTotal: 7, Quality: model.QualityCommFail},
		{Bucket: bucket, DeviceID: "d", TagKey: "kw3", Avg: f64(0), Min: f64(0), Max: f64(0), NGood: math.MaxInt32, NTotal: math.MaxInt32, Quality: model.QualityGood},
	}}
	if _, err := b.Append(ctx, in); err != nil {
		t.Fatal(err)
	}
	out, last, err := b.Peek(ctx, 10)
	if err != nil || last != 3 {
		t.Fatalf("peek last=%d err=%v", last, err)
	}
	if !reflect.DeepEqual(out, in) {
		t.Fatalf("mismatch\n got %+v\nwant %+v", out, in)
	}
	if st := b.Stats(); st.Aggregates != 3 || st.Rows() != 3 {
		t.Fatalf("stats %+v", st)
	}
}

func TestUpgradeFromV0(t *testing.T) {
	ctx := context.Background()
	p := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", p)
	if err != nil {
		t.Fatal(err)
	}
	ts := time.UnixMilli(1700000000000).UTC()
	evID := "11111111-2222-3333-4444-555555555555"
	for _, stmt := range []string{
		`PRAGMA auto_vacuum=INCREMENTAL`,
		`PRAGMA journal_mode=WAL`,
		`CREATE TABLE rows(
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			kind INTEGER NOT NULL,
			time_ms INTEGER NOT NULL,
			device_id TEXT,
			tag_key TEXT,
			fval REAL,
			ival INTEGER,
			quality INTEGER,
			event_id TEXT,
			event_kind TEXT,
			detail TEXT)`,
		`CREATE INDEX rows_kind_id ON rows(kind, id)`,
		`INSERT INTO rows(kind,time_ms,device_id,tag_key,fval,quality) VALUES(0,1700000000000,'d','kw',4.5,0)`,
		`INSERT INTO rows(kind,time_ms,device_id,tag_key,ival,quality) VALUES(1,1700000000000,'d','kwh',99,0)`,
		`INSERT INTO rows(kind,time_ms,device_id,event_id,event_kind,detail) VALUES(2,1700000000000,NULL,'` + evID + `','k','{"a":1}')`,
	} {
		if _, err := db.Exec(stmt); err != nil {
			t.Fatal(err)
		}
	}
	var v int
	if err := db.QueryRow(`PRAGMA user_version`).Scan(&v); err != nil || v != 0 {
		t.Fatalf("setup user_version=%d err=%v", v, err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	for round := 0; round < 2; round++ { // second Open is a no-op migration
		b, err := Open(p, 1<<30)
		if err != nil {
			t.Fatal(err)
		}
		if v := userVersion(t, b); v != 1 {
			t.Fatalf("user_version=%d", v)
		}
		if round == 0 {
			out, last, err := b.Peek(ctx, 10)
			if err != nil || last != 3 {
				t.Fatalf("peek last=%d err=%v", last, err)
			}
			if len(out.Samples) != 1 || *out.Samples[0].Value != 4.5 || !out.Samples[0].Time.Equal(ts) ||
				len(out.Counters) != 1 || *out.Counters[0].Value != 99 ||
				len(out.Events) != 1 || out.Events[0].ID.String() != evID || out.Events[0].DeviceID != nil {
				t.Fatalf("old rows wrong: %+v", out)
			}
			agg := model.Aggregate{Bucket: ts, DeviceID: "d", TagKey: "kw", Avg: f64(1), Min: f64(0), Max: f64(2), NGood: 2, NTotal: 2}
			if _, err := b.Append(ctx, model.Batch{Aggregates: []model.Aggregate{agg}}); err != nil {
				t.Fatal(err)
			}
			out, last, err = b.Peek(ctx, 10)
			if err != nil || last != 4 || len(out.Aggregates) != 1 || !reflect.DeepEqual(out.Aggregates[0], agg) {
				t.Fatalf("agg after upgrade: last=%d err=%v %+v", last, err, out)
			}
		} else if st := b.Stats(); st.Rows() != 4 || st.Aggregates != 1 {
			t.Fatalf("reopen stats %+v", st)
		}
		if err := b.Close(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestEvictionOrderWithAggregates(t *testing.T) {
	ctx := context.Background()
	b, _ := open(t, 64*1024)
	ts := model.Now()
	bucket := ts.Truncate(time.Minute)
	var bt model.Batch
	for i := 0; i < 800; i++ {
		bt.Samples = append(bt.Samples, model.Sample{Time: ts, DeviceID: "device-0001", TagKey: "tag-key-long-name", Value: f64(float64(i))})
		bt.Aggregates = append(bt.Aggregates, model.Aggregate{Bucket: bucket, DeviceID: "device-0001", TagKey: "tag-key-long-name", Avg: f64(1), Min: f64(0), Max: f64(2), NGood: 1, NTotal: 1})
		bt.Events = append(bt.Events, model.NewEvent("k", nil, map[string]any{"i": i}))
		bt.Counters = append(bt.Counters, model.CounterReading{Time: ts, DeviceID: "device-0001", TagKey: "c", Value: i64(int64(i))})
	}
	// Append in separate batches so nothing is evicted before the cap is crossed
	// by the full set; use a large cap buffer to count exact kinds later.
	ev, err := b.Append(ctx, bt)
	if err != nil {
		t.Fatal(err)
	}
	st := b.Stats()
	if st.UsedBytes > 64*1024 {
		t.Fatalf("cap exceeded: %+v", st)
	}
	if ev.Samples != 800 {
		t.Fatalf("samples must go first: %+v", ev)
	}
	if ev.Aggregates == 0 {
		t.Fatalf("aggregates must go after samples: %+v", ev)
	}
	if ev.Events > 0 && st.Aggregates != 0 {
		t.Fatalf("events evicted while aggregates remain: %+v %+v", ev, st)
	}
	if ev.Counters > 0 && st.Events != 0 {
		t.Fatalf("counters evicted while events remain: %+v %+v", ev, st)
	}
	if ev.Aggregates < 800 && (ev.Events != 0 || ev.Counters != 0) {
		t.Fatalf("later kinds touched early: %+v", ev)
	}
	if ev.Total() != ev.Samples+ev.Aggregates+ev.Events+ev.Counters {
		t.Fatal("Total")
	}
}
