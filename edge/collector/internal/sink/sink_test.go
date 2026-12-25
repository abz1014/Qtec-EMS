package sink

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/buffer"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
)

var errDown = errors.New("fake: database down")

// poisonErr stands in for a database rejection caused by the rows themselves
// (SQLSTATE 22003 on PostgreSQL).
type poisonErr struct{}

func (poisonErr) Error() string { return "numeric value out of range" }

// Classify mimics a backend: poison rows are non-transient with code 22003,
// everything else (down, cancellation, unknown) is transient.
func (f *fakeStore) Classify(err error) (bool, string) {
	if errors.As(err, &poisonErr{}) {
		return false, "22003"
	}
	return true, ""
}

type call struct {
	op       string // ping, sync, write
	path     storage.Path
	rows     int
	minCtr   int64 // smallest counter value written (counters carry their sequence number)
	maxCtr   int64
	hasCtr   bool
	rejected bool
}

// fakeStore is a controllable, recording, idempotent Store.
type fakeStore struct {
	mu        sync.Mutex
	down      bool
	syncFails int
	failWrite bool // Ping works, Write fails
	gate      chan struct{}
	gatePath  storage.Path // when set, only writes with this path wait on gate
	calls     []call
	keys      map[string]int
	bad       []string
	started   chan struct{}              // receives once a write reaches the gate
	poison    map[int64]bool             // counter values whose batch fails with SQLSTATE 22003
	poisonAgg map[string]bool            // aggregate tag keys whose batch fails with SQLSTATE 22003
	aggs      map[string]model.Aggregate // stored aggregates by (device, tag, bucket)
}

func newFake() *fakeStore {
	return &fakeStore{keys: map[string]int{}, started: make(chan struct{}, 64)}
}

func (f *fakeStore) set(fn func(*fakeStore)) {
	f.mu.Lock()
	fn(f)
	f.mu.Unlock()
}

func (f *fakeStore) Ping(context.Context) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, call{op: "ping"})
	if f.down {
		return errDown
	}
	return nil
}

func (f *fakeStore) Sync(context.Context, storage.SyncSpec) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.syncFails > 0 {
		f.syncFails--
		f.calls = append(f.calls, call{op: "sync", rejected: true})
		return errors.New("fake: sync failed")
	}
	f.calls = append(f.calls, call{op: "sync"})
	return nil
}

func (f *fakeStore) Write(ctx context.Context, b model.Batch, path storage.Path) (storage.WriteResult, error) {
	f.mu.Lock()
	gate := f.gate
	if f.gatePath != "" && f.gatePath != path {
		gate = nil
	}
	f.mu.Unlock()
	if gate != nil {
		select {
		case f.started <- struct{}{}:
		default:
		}
		select {
		case <-gate:
		case <-ctx.Done():
			return storage.WriteResult{}, ctx.Err()
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	c := call{op: "write", path: path, rows: b.Len()}
	if f.down || f.failWrite {
		c.rejected = true
		f.calls = append(f.calls, c)
		return storage.WriteResult{}, errDown
	}
	for _, r := range b.Counters {
		if f.poison[*r.Value] {
			c.rejected = true
			f.calls = append(f.calls, c)
			return storage.WriteResult{}, poisonErr{}
		}
	}
	for _, a := range b.Aggregates {
		if f.poisonAgg[a.TagKey] {
			c.rejected = true
			f.calls = append(f.calls, c)
			return storage.WriteResult{}, poisonErr{}
		}
	}
	var res storage.WriteResult
	for _, a := range b.Aggregates {
		k := fmt.Sprintf("a|%s|%s|%d", a.DeviceID, a.TagKey, a.Bucket.UnixMilli())
		if f.aggs == nil {
			f.aggs = map[string]model.Aggregate{}
		}
		if _, ok := f.aggs[k]; !ok {
			f.aggs[k] = a // ON CONFLICT DO NOTHING keeps the first
		}
		f.put(k, &res.Aggregates)
	}
	for _, s := range b.Samples {
		if !s.Quality.Persistable() {
			f.bad = append(f.bad, "sample "+s.TagKey)
		}
		f.put(fmt.Sprintf("s|%s|%s|%d", s.DeviceID, s.TagKey, s.Time.UnixMilli()), &res.Samples)
	}
	for _, r := range b.Counters {
		if !r.Quality.Persistable() {
			f.bad = append(f.bad, "counter "+r.TagKey)
		}
		v := *r.Value
		if !c.hasCtr || v < c.minCtr {
			c.minCtr = v
		}
		if !c.hasCtr || v > c.maxCtr {
			c.maxCtr = v
		}
		c.hasCtr = true
		f.put(fmt.Sprintf("c|%s|%s|%d", r.DeviceID, r.TagKey, r.Time.UnixMilli()), &res.Counters)
	}
	for _, e := range b.Events {
		f.put("e|"+e.ID.String(), &res.Events)
	}
	f.calls = append(f.calls, c)
	return res, nil
}

// put records a key; the first write of a key counts as inserted (ON CONFLICT DO NOTHING).
func (f *fakeStore) put(k string, inserted *int64) {
	if f.keys[k] == 0 {
		*inserted++
	}
	f.keys[k]++
}

func (f *fakeStore) uniqueKeys() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.keys)
}

func (f *fakeStore) count(op string, path storage.Path) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, c := range f.calls {
		if c.op == op && !c.rejected && (path == "" || c.path == path) {
			n++
		}
	}
	return n
}

func (f *fakeStore) snapshot() []call {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]call(nil), f.calls...)
}

// --- helpers ---

func quiet() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

func fastCfg() Config {
	return Config{
		BatchSize: 500, FlushInterval: 10 * time.Millisecond, RetryInterval: 20 * time.Millisecond,
		BackfillChunk: 7, CloseTimeout: 2 * time.Second,
	}
}

func openBuf(t *testing.T, path string) *buffer.Buffer {
	t.Helper()
	b, err := buffer.Open(path, 64<<20)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func newBuf(t *testing.T) (*buffer.Buffer, string) {
	t.Helper()
	p := filepath.Join(t.TempDir(), "buf.db")
	b := openBuf(t, p)
	t.Cleanup(func() { _ = b.Close() })
	return b, p
}

var baseTime = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

// counters builds n counter rows with sequence numbers [from, from+n). The
// value and the timestamp (ms) both equal the sequence number.
func counters(from, n int) []model.CounterReading {
	out := make([]model.CounterReading, n)
	for i := range out {
		v := int64(from + i)
		out[i] = model.CounterReading{Time: baseTime.Add(time.Duration(v) * time.Millisecond), DeviceID: "d1", TagKey: "e_act", Value: &v}
	}
	return out
}

func samples(from, n int) []model.Sample {
	out := make([]model.Sample, n)
	for i := range out {
		v := float64(from + i)
		out[i] = model.Sample{Time: baseTime.Add(time.Duration(from+i) * time.Millisecond), DeviceID: "d1", TagKey: "p", Value: &v}
	}
	return out
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

type running struct {
	s    *Sink
	done chan struct{}
}

func start(t *testing.T, st Store, buf Buffer, cfg Config) *running {
	t.Helper()
	s := New(st, buf, cfg, storage.SyncSpec{}, quiet())
	ctx, cancel := context.WithCancel(context.Background())
	r := &running{s: s, done: make(chan struct{})}
	go func() { s.Run(ctx); close(r.done) }()
	t.Cleanup(func() {
		cancel()
		<-r.done
	})
	return r
}

func (r *running) close(t *testing.T) {
	t.Helper()
	if err := r.s.Close(context.Background()); err != nil {
		t.Fatalf("Close: %v", err)
	}
}

// --- tests ---

func TestDBDownFromStartThenRecover(t *testing.T) {
	f := newFake()
	f.set(func(f *fakeStore) { f.down = true })
	buf, _ := newBuf(t)
	r := start(t, f, buf, fastCfg())

	const n = 60
	total := 0
	for i := 0; i < n; i += 10 {
		r.s.Enqueue(model.Batch{Counters: counters(i, 10)})
		total += 10
		time.Sleep(15 * time.Millisecond) // spread over several flushes
	}
	waitFor(t, "rows buffered", func() bool { return buf.Stats().Rows() == total })
	if r.s.DBUp() {
		t.Fatal("DBUp while down")
	}
	if got := f.count("write", ""); got != 0 {
		t.Fatalf("writes while down: %d", got)
	}
	if f.uniqueKeys() != 0 {
		t.Fatal("rows reached the store while down")
	}

	// Recovery: the first Sync attempt fails, the second succeeds.
	f.set(func(f *fakeStore) { f.down = false; f.syncFails = 1 })
	waitFor(t, "buffer drained", func() bool { return buf.Stats().Rows() == 0 && r.s.DBUp() })
	if got := f.uniqueKeys(); got != total {
		t.Fatalf("store has %d rows, want %d", got, total)
	}

	calls := f.snapshot()
	syncOK, firstWrite := -1, -1
	okSyncs := 0
	for i, c := range calls {
		switch {
		case c.op == "sync" && !c.rejected:
			okSyncs++
			if syncOK < 0 {
				syncOK = i
			}
		case c.op == "write" && !c.rejected && firstWrite < 0:
			firstWrite = i
		}
	}
	if okSyncs != 1 {
		t.Fatalf("successful syncs = %d, want 1", okSyncs)
	}
	if syncOK < 0 || firstWrite < 0 || syncOK > firstWrite {
		t.Fatalf("Sync (%d) must precede the first Write (%d)", syncOK, firstWrite)
	}

	// Oldest first: backfill chunks are strictly increasing in counter sequence.
	prevMax := int64(-1)
	chunks := 0
	for _, c := range calls {
		if c.op != "write" || c.path != storage.PathBackfill || c.rejected {
			continue
		}
		chunks++
		if c.minCtr <= prevMax {
			t.Fatalf("backfill out of order: chunk min %d <= previous max %d", c.minCtr, prevMax)
		}
		prevMax = c.maxCtr
	}
	if chunks < 2 {
		t.Fatalf("expected several backfill chunks, got %d", chunks)
	}
	if prevMax != n-1 {
		t.Fatalf("last backfilled counter = %d, want %d", prevMax, n-1)
	}
	r.close(t)
}

func TestLiveWritesContinueDuringBackfill(t *testing.T) {
	f := newFake()
	f.set(func(f *fakeStore) { f.down = true })
	buf, _ := newBuf(t)
	r := start(t, f, buf, fastCfg())

	r.s.Enqueue(model.Batch{Counters: counters(0, 20)})
	waitFor(t, "buffered", func() bool { return buf.Stats().Rows() == 20 })

	// Backfill writes stall; live writes must still go through.
	gate := make(chan struct{})
	f.set(func(f *fakeStore) { f.down = false; f.gate = gate; f.gatePath = storage.PathBackfill })
	select {
	case <-f.started:
	case <-time.After(10 * time.Second):
		t.Fatal("backfill never started")
	}
	r.s.Enqueue(model.Batch{Counters: counters(1000, 5)})
	waitFor(t, "live write during stalled backfill", func() bool { return f.count("write", storage.PathLive) >= 1 })
	if buf.Stats().Rows() != 20 {
		t.Fatalf("buffer changed while backfill stalled: %d", buf.Stats().Rows())
	}
	close(gate)
	waitFor(t, "drain", func() bool { return buf.Stats().Rows() == 0 })
	if got := f.uniqueKeys(); got != 25 {
		t.Fatalf("store rows = %d, want 25", got)
	}
	r.close(t)
}

func TestWriteFailureRoutesToBufferNoLoss(t *testing.T) {
	f := newFake()
	buf, _ := newBuf(t)
	cfg := fastCfg()
	cfg.RetryInterval = time.Hour // stay down after the failure
	r := start(t, f, buf, cfg)

	r.s.Enqueue(model.Batch{Counters: counters(0, 10), Samples: samples(0, 5)})
	waitFor(t, "first batch written", func() bool { return f.uniqueKeys() == 15 })
	if !r.s.DBUp() {
		t.Fatal("DB should be up")
	}

	f.set(func(f *fakeStore) { f.failWrite = true })
	r.s.Enqueue(model.Batch{Counters: counters(100, 10), Samples: samples(100, 5)})
	waitFor(t, "second batch buffered", func() bool { return buf.Stats().Rows() == 15 })
	if r.s.DBUp() {
		t.Fatal("DBUp after write failure")
	}
	// Further rows go straight to the buffer (retry interval not elapsed).
	r.s.Enqueue(model.Batch{Counters: counters(200, 3)})
	waitFor(t, "third batch buffered", func() bool { return buf.Stats().Rows() == 18 })

	if got := f.uniqueKeys() + buf.Stats().Rows(); got != 33 {
		t.Fatalf("written+buffered = %d, want 33", got)
	}
	st := r.s.Stats()
	if st.Enqueued != 33 {
		t.Fatalf("enqueued = %d", st.Enqueued)
	}
}

func TestMidRunFailureRecoversAndDrains(t *testing.T) {
	f := newFake()
	buf, _ := newBuf(t)
	r := start(t, f, buf, fastCfg())

	r.s.Enqueue(model.Batch{Counters: counters(0, 10)})
	waitFor(t, "first", func() bool { return f.uniqueKeys() == 10 })
	f.set(func(f *fakeStore) { f.failWrite = true })
	r.s.Enqueue(model.Batch{Counters: counters(10, 10)})
	waitFor(t, "buffered", func() bool { return buf.Stats().Rows() == 10 })
	f.set(func(f *fakeStore) { f.failWrite = false })
	waitFor(t, "recovered", func() bool { return buf.Stats().Rows() == 0 && f.uniqueKeys() == 20 })
	if f.count("sync", "") < 2 {
		t.Fatalf("expected a re-sync after the outage, syncs=%d", f.count("sync", ""))
	}
	r.close(t)
}

// ackFailBuffer simulates a crash between the database commit and the Ack.
type ackFailBuffer struct {
	Buffer
	fail  atomic.Bool
	fails atomic.Int32
}

func (a *ackFailBuffer) Ack(ctx context.Context, id int64) error {
	if a.fail.Load() {
		a.fails.Add(1)
		return errors.New("fake: crashed before ack")
	}
	return a.Buffer.Ack(ctx, id)
}

func TestCrashBetweenWriteAndAckReplaysWithoutLossOrDuplicates(t *testing.T) {
	f := newFake()
	f.set(func(f *fakeStore) { f.down = true })
	p := filepath.Join(t.TempDir(), "buf.db")
	buf1 := openBuf(t, p)

	// Phase 1: outage, rows go to the buffer.
	r1 := start(t, f, &ackFailBuffer{Buffer: buf1}, fastCfg())
	r1.s.Enqueue(model.Batch{Counters: counters(0, 30), Samples: samples(0, 10), Events: []model.Event{model.NewEvent(model.EventServiceStart, nil, nil)}})
	const total = 41
	waitFor(t, "buffered", func() bool { return buf1.Stats().Rows() == total })
	_ = r1.s.Close(context.Background())

	// Phase 2: DB back, but the process "crashes" before every Ack.
	crash := &ackFailBuffer{Buffer: buf1}
	crash.fail.Store(true)
	f.set(func(f *fakeStore) { f.down = false })
	r2 := start(t, f, crash, fastCfg())
	waitFor(t, "write committed, ack failed", func() bool { return crash.fails.Load() >= 1 && f.uniqueKeys() > 0 })
	_ = r2.s.Close(context.Background()) // simulated crash: nothing was acked
	if got := buf1.Stats().Rows(); got != total {
		t.Fatalf("buffer rows after crash = %d, want %d (nothing acked)", got, total)
	}
	if err := buf1.Close(); err != nil {
		t.Fatal(err)
	}

	// Phase 3: restart on the same buffer file; rows replay.
	buf2 := openBuf(t, p)
	t.Cleanup(func() { _ = buf2.Close() })
	if got := buf2.Stats().Rows(); got != total {
		t.Fatalf("reopened buffer rows = %d, want %d", got, total)
	}
	r3 := start(t, f, buf2, fastCfg())
	r3.s.Enqueue(model.Batch{Counters: counters(500, 5)}) // live rows during replay
	waitFor(t, "replayed", func() bool { return buf2.Stats().Rows() == 0 && f.uniqueKeys() == total+5 })
	r3.close(t)

	f.mu.Lock()
	defer f.mu.Unlock()
	dups := 0
	for k, n := range f.keys {
		if n < 1 {
			t.Fatalf("key %s never written", k)
		}
		dups += n - 1
	}
	if dups == 0 {
		t.Fatal("expected the crash to cause at least one replayed (deduplicated) row")
	}
	if len(f.keys) != total+5 {
		t.Fatalf("unique rows = %d, want %d", len(f.keys), total+5)
	}
}

func TestEnqueueNeverBlocksWhileStoreStalled(t *testing.T) {
	f := newFake()
	gate := make(chan struct{})
	f.set(func(f *fakeStore) { f.gate = gate })
	buf, _ := newBuf(t)
	cfg := fastCfg()
	cfg.BatchSize = 10
	r := start(t, f, buf, cfg)

	r.s.Enqueue(model.Batch{Counters: counters(0, 10)})
	select {
	case <-f.started:
	case <-time.After(10 * time.Second):
		t.Fatal("write never stalled")
	}

	var worst time.Duration
	ok := false
	for attempt := 0; attempt < 5 && !ok; attempt++ {
		worst = 0
		for i := 0; i < 200; i++ {
			b := model.Batch{Counters: counters(1000+attempt*1000+i, 1)}
			t0 := time.Now()
			r.s.Enqueue(b)
			if d := time.Since(t0); d > worst {
				worst = d
			}
		}
		ok = worst < enqueueLatency
	}
	if !ok {
		t.Fatalf("Enqueue blocked: worst call took %v", worst)
	}
	if err := r.s.Close(context.Background()); err != nil { // gate respects ctx, rows go to the buffer
		t.Fatal(err)
	}
	close(gate)
	if got := buf.Stats().Rows(); got < 10 {
		t.Fatalf("stalled rows not buffered at close: %d", got)
	}
}

func TestStaleRowsDropped(t *testing.T) {
	f := newFake()
	buf, _ := newBuf(t)
	r := start(t, f, buf, fastCfg())

	smp := samples(0, 4)
	smp[1].Quality = model.QualityStale
	smp[2].Quality = model.QualityCommFail // persistable
	smp[3].Quality = model.Quality(9)      // unknown
	ctrs := counters(0, 3)
	ctrs[0].Quality = model.QualityStale
	r.s.Enqueue(model.Batch{Samples: smp, Counters: ctrs})
	waitFor(t, "written", func() bool { return f.uniqueKeys() == 4 })
	r.close(t)

	f.mu.Lock()
	bad := f.bad
	f.mu.Unlock()
	if len(bad) != 0 {
		t.Fatalf("non-persistable rows reached the store: %v", bad)
	}
	if got := r.s.Stats().DroppedStale; got != 3 {
		t.Fatalf("DroppedStale = %d, want 3", got)
	}
	if got := buf.Stats().Rows(); got != 0 {
		t.Fatalf("stale rows reached the buffer: %d", got)
	}
}

func TestMemQueueOverflowDropsOldestSamplesFirst(t *testing.T) {
	cfg := fastCfg()
	cfg.MemQueueMax = 10
	cfg.BatchSize = 1000
	s := New(newFake(), nil, cfg, storage.SyncSpec{}, quiet())

	ev := []model.Event{model.NewEvent("k", nil, nil), model.NewEvent("k", nil, nil)}
	s.Enqueue(model.Batch{Samples: samples(0, 8), Counters: counters(0, 3), Events: ev}) // 13 rows
	st := s.Stats()
	if st.QueueLen != 10 || st.DroppedMemSamples != 3 || st.DroppedMemCounters != 0 || st.DroppedMemEvents != 0 {
		t.Fatalf("after first overflow: %+v", st)
	}
	s.mu.Lock()
	first := s.queue.Samples[0].Time
	s.mu.Unlock()
	if want := baseTime.Add(3 * time.Millisecond); !first.Equal(want) {
		t.Fatalf("oldest remaining sample = %v, want %v (oldest dropped first)", first, want)
	}

	// More counters: remaining samples go first, then events, then oldest counters.
	s.Enqueue(model.Batch{Counters: counters(100, 20)})
	st = s.Stats()
	if st.QueueLen != 10 || st.DroppedMemSamples != 8 || st.DroppedMemEvents != 2 || st.DroppedMemCounters != 13 {
		t.Fatalf("after second overflow: %+v", st)
	}
	s.mu.Lock()
	oldest := *s.queue.Counters[0].Value
	s.mu.Unlock()
	if oldest != 110 {
		t.Fatalf("oldest remaining counter = %d, want 110", oldest)
	}
}

// evictOnce returns a fixed Evicted from its first Append.
type evictOnce struct {
	Buffer
	once sync.Once
	ev   buffer.Evicted
}

func (e *evictOnce) Append(ctx context.Context, b model.Batch) (buffer.Evicted, error) {
	ev, err := e.Buffer.Append(ctx, b)
	e.once.Do(func() { ev = e.ev })
	return ev, err
}

func TestBufferEvictionProducesEvent(t *testing.T) {
	f := newFake()
	f.set(func(f *fakeStore) { f.down = true })
	buf, _ := newBuf(t)
	eb := &evictOnce{Buffer: buf, ev: buffer.Evicted{Samples: 12, Counters: 3}}
	r := start(t, f, eb, fastCfg())

	r.s.Enqueue(model.Batch{Counters: counters(0, 5)})
	// 5 counters, then the buffer_eviction event in the next flush.
	waitFor(t, "event buffered", func() bool { return buf.Stats().Events == 1 })
	r.close(t)

	got, _, err := buf.Peek(context.Background(), 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Events) != 1 {
		t.Fatalf("events = %d", len(got.Events))
	}
	e := got.Events[0]
	if e.Kind != model.EventBufferEviction || e.DeviceID != nil {
		t.Fatalf("event = %+v", e)
	}
	if fmt.Sprint(e.Detail["samples"]) != "12" || fmt.Sprint(e.Detail["counters"]) != "3" || fmt.Sprint(e.Detail["events"]) != "0" {
		t.Fatalf("detail = %v", e.Detail)
	}
}

func TestCloseFlushesToStoreWhenUp(t *testing.T) {
	f := newFake()
	buf, _ := newBuf(t)
	cfg := fastCfg()
	cfg.FlushInterval = time.Hour
	r := start(t, f, buf, cfg)

	r.s.Enqueue(model.Batch{Counters: counters(0, 10), Samples: samples(0, 4), Events: []model.Event{model.NewEvent(model.EventServiceStop, nil, nil)}})
	r.close(t)
	if got := f.uniqueKeys(); got != 15 {
		t.Fatalf("store rows = %d, want 15", got)
	}
	if buf.Stats().Rows() != 0 {
		t.Fatal("buffer should be empty")
	}
}

func TestCloseFlushesToBufferWhenDown(t *testing.T) {
	f := newFake()
	f.set(func(f *fakeStore) { f.down = true })
	buf, _ := newBuf(t)
	cfg := fastCfg()
	cfg.FlushInterval = time.Hour
	r := start(t, f, buf, cfg)

	r.s.Enqueue(model.Batch{Counters: counters(0, 10), Samples: samples(0, 4)})
	r.close(t)
	if got := buf.Stats().Rows(); got != 14 {
		t.Fatalf("buffered = %d, want 14", got)
	}
	if f.uniqueKeys() != 0 {
		t.Fatal("rows reached the down store")
	}
	// Enqueue after Close is rejected, not silently queued.
	r.s.Enqueue(model.Batch{Counters: counters(99, 1)})
	if r.s.Stats().DroppedClosed != 1 {
		t.Fatal("enqueue after Close should be counted as dropped")
	}
}

func TestCloseWithinTimeoutWhenStoreStalls(t *testing.T) {
	f := newFake()
	gate := make(chan struct{})
	defer close(gate)
	f.set(func(f *fakeStore) { f.gate = gate })
	buf, _ := newBuf(t)
	cfg := fastCfg()
	cfg.FlushInterval = time.Hour
	cfg.CloseTimeout = 400 * time.Millisecond
	s := New(f, buf, cfg, storage.SyncSpec{}, quiet()) // Run never started

	s.Enqueue(model.Batch{Counters: counters(0, 10)})
	t0 := time.Now()
	if err := s.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	if d := time.Since(t0); d > cfg.CloseTimeout+500*time.Millisecond {
		t.Fatalf("Close took %v", d)
	}
	if got := buf.Stats().Rows(); got != 10 {
		t.Fatalf("rows buffered after stalled close = %d, want 10", got)
	}
}

func TestBufferFailureKeepsRowsInMemory(t *testing.T) {
	f := newFake()
	f.set(func(f *fakeStore) { f.down = true })
	fb := &failingBuffer{}
	fb.fail.Store(true)
	s := New(f, fb, fastCfg(), storage.SyncSpec{}, quiet())
	s.Enqueue(model.Batch{Counters: counters(0, 5)})
	s.flush(context.Background(), context.Background(), false)
	if s.BufferWritable() {
		t.Fatal("BufferWritable should be false after a failed Append")
	}
	if got := s.Stats().QueueLen; got != 5 {
		t.Fatalf("rows must stay queued, queue=%d", got)
	}
	fb.fail.Store(false)
	s.flush(context.Background(), context.Background(), false)
	if !s.BufferWritable() || s.Stats().QueueLen != 0 || fb.rows != 5 {
		t.Fatalf("after recovery: writable=%v queue=%d rows=%d", s.BufferWritable(), s.Stats().QueueLen, fb.rows)
	}
}

type failingBuffer struct {
	fail atomic.Bool
	rows int
}

func (b *failingBuffer) Append(_ context.Context, x model.Batch) (buffer.Evicted, error) {
	if b.fail.Load() {
		return buffer.Evicted{}, errors.New("fake: disk full")
	}
	b.rows += x.Len()
	return buffer.Evicted{}, nil
}
func (b *failingBuffer) Peek(context.Context, int) (model.Batch, int64, error) {
	return model.Batch{}, 0, nil
}
func (b *failingBuffer) Ack(context.Context, int64) error { return nil }
func (b *failingBuffer) Stats() buffer.Stats              { return buffer.Stats{} }

func readLines(t *testing.T, path string) []string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		t.Fatal(err)
	}
	return strings.Split(strings.TrimSpace(string(data)), "\n")
}

func TestPoisonRowsAreDeadLetteredLive(t *testing.T) {
	f := newFake()
	f.set(func(f *fakeStore) { f.poison = map[int64]bool{5: true, 13: true} })
	buf, _ := newBuf(t)
	cfg := fastCfg()
	cfg.DeadLetterPath = filepath.Join(t.TempDir(), "deadletter.jsonl")
	r := start(t, f, buf, cfg)

	r.s.Enqueue(model.Batch{Counters: counters(0, 20), Samples: samples(0, 3)})
	waitFor(t, "good rows written", func() bool { return f.uniqueKeys() == 21 })
	waitFor(t, "dead-lettered", func() bool { return r.s.Stats().DeadLettered == 2 })
	if !r.s.DBUp() {
		t.Fatal("DB marked down by a poison row")
	}
	if buf.Stats().Rows() != 0 {
		t.Fatalf("poison rows leaked into the buffer: %+v", buf.Stats())
	}
	lines := readLines(t, cfg.DeadLetterPath)
	if len(lines) != 2 || !strings.Contains(lines[0], `"sqlstate":"22003"`) || !strings.Contains(lines[0], `"value":5`) || !strings.Contains(lines[1], `"value":13`) {
		t.Fatalf("dead-letter file: %q", lines)
	}
	r.close(t)
}

func TestPoisonRowsDoNotBlockBackfill(t *testing.T) {
	f := newFake()
	f.set(func(f *fakeStore) { f.down = true; f.poison = map[int64]bool{3: true, 4: true, 17: true} })
	buf, _ := newBuf(t)
	cfg := fastCfg()
	cfg.DeadLetterPath = filepath.Join(t.TempDir(), "deadletter.jsonl")
	r := start(t, f, buf, cfg)

	r.s.Enqueue(model.Batch{Counters: counters(0, 25)})
	waitFor(t, "buffered", func() bool { return buf.Stats().Rows() == 25 })
	f.set(func(f *fakeStore) { f.down = false })
	waitFor(t, "backfill drained", func() bool { return buf.Stats().Rows() == 0 && f.uniqueKeys() == 22 })
	if !r.s.DBUp() {
		t.Fatal("DB marked down by poison rows during backfill")
	}
	if got := r.s.Stats().DeadLettered; got != 3 {
		t.Fatalf("DeadLettered = %d, want 3", got)
	}
	if lines := readLines(t, cfg.DeadLetterPath); len(lines) != 3 {
		t.Fatalf("dead-letter lines = %d, want 3", len(lines))
	}
	r.close(t)
}

// A write already in flight in the Run loop when Close starts must be allowed to
// finish. Cancelling it sent the row to the buffer instead of the database
// (seen as TestSmokeWithDatabase finding no service_stop event in the database).
func TestCloseLetsInFlightWriteFinish(t *testing.T) {
	f := newFake()
	gate := make(chan struct{})
	f.set(func(f *fakeStore) { f.gate = gate })
	buf, _ := newBuf(t)
	cfg := fastCfg()
	cfg.FlushInterval = time.Hour
	r := start(t, f, buf, cfg)

	r.s.Enqueue(model.Batch{Events: []model.Event{model.NewEvent(model.EventServiceStop, nil, nil)}})
	r.s.wake <- struct{}{} // the Run loop takes the batch and blocks in Write
	select {
	case <-f.started:
	case <-time.After(5 * time.Second):
		t.Fatal("write never started")
	}
	closed := make(chan error, 1)
	go func() { closed <- r.s.Close(context.Background()) }()
	time.Sleep(50 * time.Millisecond) // let Close begin while the write is in flight
	close(gate)
	if err := <-closed; err != nil {
		t.Fatalf("Close: %v", err)
	}
	if got := f.uniqueKeys(); got != 1 {
		t.Fatalf("store rows = %d, want 1", got)
	}
	if got := buf.Stats().Rows(); got != 0 {
		t.Fatalf("buffered = %d, want 0 (the row must reach the database)", got)
	}
}

func TestWarnSkippedReportsHeldReadings(t *testing.T) {
	var out bytes.Buffer
	s := &Sink{log: slog.New(slog.NewTextHandler(&out, nil))}
	s.warnSkipped(storage.WriteResult{Held: 3})
	for _, want := range []string{"level=WARN", "held counters were not stored; run the unit correction", "held_readings=3"} {
		if !strings.Contains(out.String(), want) {
			t.Fatalf("warning misses %q: %s", want, out.String())
		}
	}
}
