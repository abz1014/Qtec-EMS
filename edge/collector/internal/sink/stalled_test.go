package sink

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/buffer"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

// stalledBuffer blocks every Append until release is closed: a buffer that is
// stuck inside an eviction.
type stalledBuffer struct {
	Buffer
	started chan struct{}
	release chan struct{}
}

func (b *stalledBuffer) Append(ctx context.Context, batch model.Batch) (buffer.Evicted, error) {
	select {
	case b.started <- struct{}{}:
	default:
	}
	<-b.release
	return b.Buffer.Append(ctx, batch)
}

// Eviction runs inside Buffer.Append, so a slow or stuck eviction must never
// hold up Enqueue (the pollers). No latency is measured: every Enqueue below
// has to return while Append is still blocked, however slow the machine is.
// The long timeout only turns a deadlock into a readable failure.
func TestEnqueueDoesNotWaitForAStalledBufferAppend(t *testing.T) {
	f := newFake()
	f.set(func(f *fakeStore) { f.down = true })
	buf, _ := newBuf(t)
	sb := &stalledBuffer{Buffer: buf, started: make(chan struct{}, 1), release: make(chan struct{})}
	cfg := fastCfg()
	r := start(t, f, sb, cfg)
	var once sync.Once
	release := func() { once.Do(func() { close(sb.release) }) }
	t.Cleanup(release) // runs before the cleanup of start, which waits for Run

	first := make(chan struct{})
	go func() {
		defer close(first)
		r.s.Enqueue(model.Batch{Counters: counters(0, 10)})
	}()
	select {
	case <-first:
	case <-time.After(30 * time.Second):
		t.Fatal("the first Enqueue did not return")
	}
	select {
	case <-sb.started:
	case <-time.After(30 * time.Second):
		t.Fatal("Append was never called")
	}

	done := make(chan struct{})
	go func() {
		defer close(done)
		for i := 0; i < 500; i++ {
			r.s.Enqueue(model.Batch{Counters: counters(1000+i, 1)})
		}
	}()
	select {
	case <-done:
	case <-time.After(30 * time.Second):
		t.Fatal("Enqueue waits for the stalled buffer append")
	}
	if got := buf.Stats().Rows(); got != 0 {
		t.Fatalf("the append was not stalled: %d rows in the buffer", got)
	}

	release()
	r.close(t)
	if got := buf.Stats().Counters; got != 510 {
		t.Fatalf("counters in the buffer = %d, want 510", got)
	}
}
