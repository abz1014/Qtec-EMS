package sink

import (
	"context"
	"math"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
)

var aggBase = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

// aggs builds n valid aggregates for buckets [from, from+n) minutes on tag
// "kw" of device d1. Avg encodes the sequence number so values can be compared.
func aggs(from, n int) []model.Aggregate {
	out := make([]model.Aggregate, n)
	for i := range out {
		v := float64(from+i) + 0.25
		lo, hi := v-1, v+1
		out[i] = model.Aggregate{
			Bucket: aggBase.Add(time.Duration(from+i) * time.Minute), DeviceID: "d1", TagKey: "kw",
			Avg: &v, Min: &lo, Max: &hi, NGood: 5, NTotal: 6, Quality: model.QualityGood,
		}
	}
	return out
}

func (f *fakeStore) storedAggs() map[string]model.Aggregate {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make(map[string]model.Aggregate, len(f.aggs))
	for k, v := range f.aggs {
		out[k] = v
	}
	return out
}

func TestAggregatesOutageBackfillExactNoDuplicates(t *testing.T) {
	f := newFake()
	f.set(func(f *fakeStore) { f.down = true })
	buf, _ := newBuf(t)
	r := start(t, f, buf, fastCfg())

	want := aggs(0, 40)
	// a mix of kinds so chunking across kinds is exercised
	r.s.Enqueue(model.Batch{Aggregates: want[:20], Samples: samples(0, 5), Counters: counters(0, 5)})
	waitFor(t, "buffered", func() bool { return buf.Stats().Aggregates == 20 })
	r.s.Enqueue(model.Batch{Aggregates: want[20:]})
	waitFor(t, "all buffered", func() bool { return buf.Stats().Aggregates == 40 })
	if st := r.s.Stats(); st.EnqueuedAggregates != 40 || st.BufferedAggregates != 40 {
		t.Fatalf("stats while down: %+v", st)
	}

	f.set(func(f *fakeStore) { f.down = false })
	waitFor(t, "backfilled", func() bool { return buf.Stats().Rows() == 0 && len(f.storedAggs()) == 40 })
	r.s.Enqueue(model.Batch{Aggregates: aggs(40, 3)}) // live after recovery
	waitFor(t, "live", func() bool { return len(f.storedAggs()) == 43 })
	r.close(t)

	got := f.storedAggs()
	for _, a := range aggs(0, 43) {
		k := "a|d1|kw|" + strconv.FormatInt(a.Bucket.UnixMilli(), 10)
		g, ok := got[k]
		if !ok || !reflect.DeepEqual(g.Avg, a.Avg) || !reflect.DeepEqual(g.Min, a.Min) || !reflect.DeepEqual(g.Max, a.Max) ||
			g.NGood != a.NGood || g.NTotal != a.NTotal || g.Quality != a.Quality || !g.Bucket.Equal(a.Bucket) {
			t.Fatalf("aggregate %s lost or altered: got %+v want %+v", k, g, a)
		}
	}
	f.mu.Lock()
	for k, n := range f.keys {
		if strings.HasPrefix(k, "a|") && n != 1 {
			t.Errorf("aggregate %s written %d times", k, n)
		}
	}
	f.mu.Unlock()
	st := r.s.Stats()
	if st.EnqueuedAggregates != 43 || st.WrittenAggregates != 43 || st.BufferedAggregates != 40 {
		t.Fatalf("stats: %+v", st)
	}
}

func TestAggregatesNullStatsSurviveBuffer(t *testing.T) {
	f := newFake()
	f.set(func(f *fakeStore) { f.down = true })
	buf, _ := newBuf(t)
	r := start(t, f, buf, fastCfg())
	in := model.Aggregate{Bucket: aggBase, DeviceID: "d1", TagKey: "none", NGood: 0, NTotal: 3, Quality: model.QualityCommFail}
	r.s.Enqueue(model.Batch{Aggregates: []model.Aggregate{in}})
	waitFor(t, "buffered", func() bool { return buf.Stats().Aggregates == 1 })
	f.set(func(f *fakeStore) { f.down = false })
	waitFor(t, "stored", func() bool { return len(f.storedAggs()) == 1 })
	for _, g := range f.storedAggs() {
		if g.Avg != nil || g.Min != nil || g.Max != nil || g.NGood != 0 || g.NTotal != 3 || g.Quality != model.QualityCommFail {
			t.Fatalf("got %+v", g)
		}
	}
	r.close(t)
}

func TestInvalidAggregatesDroppedAndCounted(t *testing.T) {
	buf, _ := newBuf(t)
	f := newFake()
	r := start(t, f, buf, fastCfg())
	good := aggs(0, 2)
	stale := aggs(2, 1)[0]
	stale.Quality = model.QualityStale
	odd := aggs(3, 1)[0]
	odd.Bucket = odd.Bucket.Add(time.Second)
	nilAvg := aggs(4, 1)[0]
	nilAvg.Avg = nil
	r.s.Enqueue(model.Batch{Aggregates: []model.Aggregate{good[0], stale, odd, good[1], nilAvg}})
	waitFor(t, "written", func() bool { return len(f.storedAggs()) == 2 })
	st := r.s.Stats()
	if st.DroppedStale != 3 || st.DroppedInvalidAggregates != 3 || st.EnqueuedAggregates != 2 || st.Enqueued != 2 {
		t.Fatalf("stats: %+v", st)
	}
	r.close(t)
	if buf.Stats().Rows() != 0 {
		t.Fatalf("invalid rows reached the buffer: %+v", buf.Stats())
	}
}

func TestMemQueueOverflowDropOrderWithAggregates(t *testing.T) {
	cfg := fastCfg()
	cfg.MemQueueMax = 10
	cfg.BatchSize = 1000
	s := New(newFake(), nil, cfg, storage.SyncSpec{}, quiet())

	ev := []model.Event{model.NewEvent("k", nil, nil), model.NewEvent("k", nil, nil)}
	// 4 samples + 4 aggregates + 2 events + 4 counters = 14 rows, 4 over.
	s.Enqueue(model.Batch{Samples: samples(0, 4), Aggregates: aggs(0, 4), Events: ev, Counters: counters(0, 4)})
	st := s.Stats()
	if st.QueueLen != 10 || st.DroppedMemSamples != 4 || st.DroppedMemAggregates != 0 {
		t.Fatalf("step 1: %+v", st)
	}

	// 3 more aggregates: over by 3, no samples left, so oldest aggregates go.
	s.Enqueue(model.Batch{Aggregates: aggs(4, 3)})
	st = s.Stats()
	if st.QueueLen != 10 || st.DroppedMemAggregates != 3 || st.DroppedMemEvents != 0 || st.DroppedMemCounters != 0 {
		t.Fatalf("step 2: %+v", st)
	}
	s.mu.Lock()
	first := s.queue.Aggregates[0].Bucket
	s.mu.Unlock()
	if want := aggBase.Add(3 * time.Minute); !first.Equal(want) {
		t.Fatalf("oldest remaining aggregate = %v, want %v", first, want)
	}

	// Counters now: remaining 4 aggregates, then 2 events, then oldest counters.
	s.Enqueue(model.Batch{Counters: counters(100, 8)})
	st = s.Stats()
	if st.QueueLen != 10 || st.DroppedMemAggregates != 7 || st.DroppedMemEvents != 2 || st.DroppedMemCounters != 2 {
		t.Fatalf("step 3: %+v", st)
	}
	if st.DroppedMemSamples != 4 || st.EnqueuedAggregates != 7 {
		t.Fatalf("step 3 totals: %+v", st)
	}
}

func TestAggregatesRequeuedWhenBufferFails(t *testing.T) {
	f := newFake()
	f.set(func(f *fakeStore) { f.down = true })
	fb := &failingBuffer{}
	fb.fail.Store(true)
	cfg := fastCfg()
	cfg.BatchSize = 1000
	s := New(f, fb, cfg, storage.SyncSpec{}, quiet())
	s.Enqueue(model.Batch{Aggregates: aggs(0, 5), Samples: samples(0, 2)})
	s.flush(context.Background(), context.Background(), true)
	st := s.Stats()
	if st.QueueLen != 7 || st.BufferedAggregates != 0 {
		t.Fatalf("rows not requeued: %+v", st)
	}
	s.mu.Lock()
	n, first := len(s.queue.Aggregates), s.queue.Aggregates[0].Bucket
	s.mu.Unlock()
	if n != 5 || !first.Equal(aggBase) {
		t.Fatalf("queued aggregates = %d first %v", n, first)
	}
	fb.fail.Store(false)
	s.flush(context.Background(), context.Background(), false)
	if st := s.Stats(); st.QueueLen != 0 || st.BufferedAggregates != 5 || fb.rows != 7 {
		t.Fatalf("after recovery: %+v rows=%d", st, fb.rows)
	}
}

func TestSplitChunkOrderAndAggregates(t *testing.T) {
	b := model.Batch{Samples: samples(0, 3), Aggregates: aggs(0, 3), Counters: counters(0, 3), Events: []model.Event{model.NewEvent("k", nil, nil)}}
	c, rest := splitChunk(b, 4)
	if len(c.Samples) != 3 || len(c.Aggregates) != 1 || len(c.Counters) != 0 || len(c.Events) != 0 {
		t.Fatalf("chunk %+v", c)
	}
	if len(rest.Aggregates) != 2 || len(rest.Counters) != 3 || len(rest.Events) != 1 || rest.Len()+c.Len() != b.Len() {
		t.Fatalf("rest %+v", rest)
	}
}

func TestPoisonAggregateDeadLetteredOthersWritten(t *testing.T) {
	for _, outage := range []bool{false, true} {
		name := "live"
		if outage {
			name = "backfill"
		}
		t.Run(name, func(t *testing.T) {
			f := newFake()
			f.set(func(f *fakeStore) { f.poisonAgg = map[string]bool{"bad": true}; f.down = outage })
			buf, _ := newBuf(t)
			cfg := fastCfg()
			cfg.DeadLetterPath = filepath.Join(t.TempDir(), "dl.jsonl")
			r := start(t, f, buf, cfg)

			in := aggs(0, 9)
			badv := math.Pi
			bad := model.Aggregate{Bucket: aggBase.Add(30 * time.Minute), DeviceID: "d1", TagKey: "bad",
				Avg: &badv, Min: &badv, Max: &badv, NGood: 1, NTotal: 1, Quality: model.QualityGood}
			in = append(in[:4], append([]model.Aggregate{bad}, in[4:]...)...)
			r.s.Enqueue(model.Batch{Aggregates: in, Counters: counters(0, 3)})
			if outage {
				waitFor(t, "buffered", func() bool { return buf.Stats().Aggregates == 10 })
				f.set(func(f *fakeStore) { f.down = false })
			}
			waitFor(t, "good rows written", func() bool { return len(f.storedAggs()) == 9 && buf.Stats().Rows() == 0 })
			waitFor(t, "dead-lettered", func() bool { return r.s.Stats().DeadLetteredAggregates == 1 })
			if !r.s.DBUp() {
				t.Fatal("DB marked down by a poison aggregate")
			}
			for k := range f.storedAggs() {
				if strings.Contains(k, "|bad|") {
					t.Fatalf("poison stored: %s", k)
				}
			}
			lines := readLines(t, cfg.DeadLetterPath)
			if len(lines) != 1 || !strings.Contains(lines[0], `"kind":"aggregate"`) || !strings.Contains(lines[0], `"tag_key":"bad"`) ||
				!strings.Contains(lines[0], `"sqlstate":"22003"`) {
				t.Fatalf("dead-letter file: %q", lines)
			}
			if st := r.s.Stats(); st.DeadLettered != 1 {
				t.Fatalf("stats: %+v", st)
			}
			r.close(t)
		})
	}
}

func TestCloseFlushesAggregatesToBufferWhenDown(t *testing.T) {
	f := newFake()
	f.set(func(f *fakeStore) { f.down = true })
	buf, _ := newBuf(t)
	s := New(f, buf, fastCfg(), storage.SyncSpec{}, quiet())
	s.Enqueue(model.Batch{Aggregates: aggs(0, 6)})
	if err := s.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	if buf.Stats().Aggregates != 6 {
		t.Fatalf("buffer: %+v", buf.Stats())
	}
}

func TestCloseFlushesAggregatesToStoreWhenUp(t *testing.T) {
	f := newFake()
	buf, _ := newBuf(t)
	s := New(f, buf, fastCfg(), storage.SyncSpec{}, quiet())
	s.Enqueue(model.Batch{Aggregates: aggs(0, 6)})
	if err := s.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(f.storedAggs()) != 6 || buf.Stats().Rows() != 0 {
		t.Fatalf("stored %d, buffer %+v", len(f.storedAggs()), buf.Stats())
	}
}
