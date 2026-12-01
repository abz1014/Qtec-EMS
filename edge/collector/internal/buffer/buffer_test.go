package buffer

import (
	"context"
	"encoding/json"
	"math"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

func open(t *testing.T, max int64) (*Buffer, string) {
	t.Helper()
	p := filepath.Join(t.TempDir(), "buf.db")
	b, err := Open(p, max)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = b.Close() })
	return b, p
}

func f64(v float64) *float64 { return &v }
func i64(v int64) *int64     { return &v }

func TestRoundTrip(t *testing.T) {
	ctx := context.Background()
	b, _ := open(t, 1<<30)
	ts := time.UnixMilli(1700000000123).UTC()
	dev := "dev-1"
	ev := model.NewEvent(model.EventCommFail, &dev, map[string]any{"s": "x", "n": json.Number("3.5"), "nested": map[string]any{"a": true}, "l": []any{"p", json.Number("1")}, "big": json.Number("9007199254740993")})
	evNil := model.NewEvent(model.EventServiceStart, nil, nil)
	in := model.Batch{
		Samples: []model.Sample{
			{Time: ts, DeviceID: "d", TagKey: "kw", Value: f64(12.625), Quality: model.QualityGood},
			{Time: ts, DeviceID: "d", TagKey: "kw2", Value: nil, Quality: model.QualityCommFail},
		},
		Counters: []model.CounterReading{
			{Time: ts, DeviceID: "d", TagKey: "kwh", Value: i64(math.MaxInt64)},
			{Time: ts, DeviceID: "d", TagKey: "kwh", Value: i64(math.MinInt64 + 1), Quality: model.QualityBadValue},
			{Time: ts, DeviceID: "d", TagKey: "kwh", Value: nil, Quality: model.QualityCommFail},
		},
		Events: []model.Event{ev, evNil},
	}
	if _, err := b.Append(ctx, in); err != nil {
		t.Fatal(err)
	}
	out, last, err := b.Peek(ctx, 100)
	if err != nil {
		t.Fatal(err)
	}
	if last != 7 {
		t.Fatalf("lastID=%d", last)
	}
	if !reflect.DeepEqual(out, in) {
		t.Fatalf("mismatch\n got %+v\nwant %+v", out, in)
	}
	if out.Events[1].DeviceID != nil {
		t.Fatal("nil DeviceID not preserved")
	}
	if !out.Samples[0].Time.Equal(ts) || out.Samples[0].Time.Location() != time.UTC {
		t.Fatal("time")
	}
}

func TestPeekOrderAckReopen(t *testing.T) {
	ctx := context.Background()
	b, p := open(t, 1<<30)
	ts := model.Now()
	// Interleave kinds across separate appends: s, c, e, s
	appends := []model.Batch{
		{Samples: []model.Sample{{Time: ts, DeviceID: "d", TagKey: "a", Value: f64(1)}}},
		{Counters: []model.CounterReading{{Time: ts, DeviceID: "d", TagKey: "c", Value: i64(2)}}},
		{Events: []model.Event{model.NewEvent("k", nil, nil)}},
		{Samples: []model.Sample{{Time: ts, DeviceID: "d", TagKey: "b", Value: f64(3)}}},
	}
	for _, a := range appends {
		if _, err := b.Append(ctx, a); err != nil {
			t.Fatal(err)
		}
	}
	out, last, err := b.Peek(ctx, 2)
	if err != nil || out.Len() != 2 || last != 2 || len(out.Samples) != 1 || len(out.Counters) != 1 {
		t.Fatalf("peek2: %+v last=%d err=%v", out, last, err)
	}
	if err := b.Ack(ctx, last); err != nil {
		t.Fatal(err)
	}
	st := b.Stats()
	if st.Samples != 1 || st.Counters != 0 || st.Events != 1 {
		t.Fatalf("stats %+v", st)
	}
	if err := b.Close(); err != nil {
		t.Fatal(err)
	}
	b2, err := Open(p, 1<<30)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := b2.Close(); err != nil {
			t.Error(err)
		}
	})
	out, last, err = b2.Peek(ctx, 10)
	if err != nil || out.Len() != 2 || last != 4 || len(out.Events) != 1 || out.Samples[0].TagKey != "b" {
		t.Fatalf("reopen: %+v last=%d err=%v", out, last, err)
	}
	empty, l, err := func() (model.Batch, int64, error) {
		_ = b2.Ack(ctx, 4)
		return b2.Peek(ctx, 10)
	}()
	if err != nil || empty.Len() != 0 || l != 0 {
		t.Fatal("expected empty")
	}
}

func TestEviction(t *testing.T) {
	ctx := context.Background()
	const max = 1 << 20
	b, _ := open(t, max)
	ts := model.Now()
	mk := func(n int) model.Batch {
		var bt model.Batch
		for i := 0; i < n; i++ {
			bt.Samples = append(bt.Samples, model.Sample{Time: ts, DeviceID: "device-0001", TagKey: "tag-key-long-name", Value: f64(float64(i))})
		}
		return bt
	}
	// Fill with events and counters first (oldest), then samples; cap not exceeded yet.
	var base model.Batch
	for i := 0; i < 500; i++ {
		base.Events = append(base.Events, model.NewEvent("k", nil, map[string]any{"i": i}))
		base.Counters = append(base.Counters, model.CounterReading{Time: ts, DeviceID: "device-0001", TagKey: "c", Value: i64(int64(i))})
	}
	if ev, err := b.Append(ctx, base); err != nil || ev.Total() != 0 {
		t.Fatalf("base %+v %v", ev, err)
	}
	var total Evicted
	var sawSampleOnly bool
	for i := 0; i < 60 && total.Samples == 0; i++ {
		ev, err := b.Append(ctx, mk(5000))
		if err != nil {
			t.Fatal(err)
		}
		if ev.Samples > 0 {
			total.Samples += ev.Samples
			if ev.Events == 0 && ev.Counters == 0 {
				sawSampleOnly = true
			}
		}
	}
	if !sawSampleOnly {
		t.Fatal("samples never evicted alone")
	}
	st := b.Stats()
	if st.UsedBytes > max {
		t.Fatalf("used %d > cap", st.UsedBytes)
	}
	if st.Events != 500 || st.Counters != 500 {
		t.Fatalf("events/counters touched too early: %+v", st)
	}
	// Now exhaust samples: tiny cap behaviour by reopening is not possible; use a second buffer.
	b2, _ := open(t, 64*1024)
	if _, err := b2.Append(ctx, base); err != nil { // cap exceeded by events+counters alone
		t.Fatal(err)
	}
	var big model.Batch
	big.Samples = mk(3000).Samples
	big.Events = base.Events
	big.Counters = base.Counters
	before := b2.Stats().UsedBytes
	e2, err := b2.Append(ctx, big)
	if err != nil {
		t.Fatal(err)
	}
	st2 := b2.Stats()
	if e2.Samples != 3000 {
		t.Fatalf("expected all samples evicted first, got %+v", e2)
	}
	if e2.Events == 0 {
		t.Fatalf("expected events evicted after samples: %+v", e2)
	}
	if e2.Counters > 0 && st2.Events != 0 {
		t.Fatalf("counters evicted while events remain: %+v %+v", e2, st2)
	}
	if st2.UsedBytes > 64*1024 {
		t.Fatalf("used bytes did not drop: before=%d after=%d", before, st2.UsedBytes)
	}
	t.Logf("evicted=%+v remaining=%+v", e2, st2)
}

func TestPathWithSpaces(t *testing.T) {
	ctx := context.Background()
	p := t.TempDir() + "\\with space\\buf.db"
	b, err := Open(p, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := b.Close(); err != nil {
			t.Error(err)
		}
	})
	if _, err := b.Append(ctx, model.Batch{Samples: []model.Sample{{Time: model.Now(), DeviceID: "d", TagKey: "t", Value: f64(1)}}}); err != nil {
		t.Fatal(err)
	}
	if b.Stats().Samples != 1 {
		t.Fatal("row missing")
	}
}

func TestEventDetailLosslessIntegers(t *testing.T) {
	ctx := context.Background()
	b, _ := open(t, 1<<30)
	ev := model.NewEvent(model.EventCounterReset, nil, map[string]any{
		"big_int": int64(9007199254740993), // 2^53 + 1, not representable as float64
		"max":     int64(math.MaxInt64),
		"str":     "9007199254740993",
	})
	if _, err := b.Append(ctx, model.Batch{Events: []model.Event{ev}}); err != nil {
		t.Fatal(err)
	}
	out, _, err := b.Peek(ctx, 10)
	if err != nil {
		t.Fatal(err)
	}
	d := out.Events[0].Detail
	if got, ok := d["big_int"].(json.Number); !ok || got.String() != "9007199254740993" {
		t.Fatalf("big_int = %#v", d["big_int"])
	}
	if n, err := d["max"].(json.Number).Int64(); err != nil || n != math.MaxInt64 {
		t.Fatalf("max = %v %v", n, err)
	}
	if d["str"] != "9007199254740993" {
		t.Fatalf("str = %#v", d["str"])
	}
}
