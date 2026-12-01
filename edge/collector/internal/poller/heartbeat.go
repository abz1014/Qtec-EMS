package poller

import (
	"context"
	"sync"
	"sync/atomic"
	"time"
)

// beat is one worker's liveness stamp (Unix nanoseconds).
type beat struct{ ns atomic.Int64 }

func (b *beat) touch()          { b.ns.Store(time.Now().UnixNano()) }
func (b *beat) last() time.Time { return time.Unix(0, b.ns.Load()) }

var (
	beatMu  sync.Mutex
	beatSet = map[*beat]struct{}{}
)

func registerBeat(b *beat) {
	b.touch()
	beatMu.Lock()
	beatSet[b] = struct{}{}
	beatMu.Unlock()
}

func unregisterBeat(b *beat) {
	beatMu.Lock()
	delete(beatSet, b)
	beatMu.Unlock()
}

// Heartbeat returns the time of the oldest liveness stamp among all running
// workers, so a single stuck worker makes the whole scheduler look stale. It
// returns the zero time when no worker is running. Workers stamp it on every
// scheduler iteration and before every request attempt, so it ages only when a
// worker is stuck (not while it waits for a due time or backs off).
func Heartbeat() time.Time {
	beatMu.Lock()
	defer beatMu.Unlock()
	var oldest time.Time
	for b := range beatSet {
		if t := b.last(); oldest.IsZero() || t.Before(oldest) {
			oldest = t
		}
	}
	return oldest
}

// Alive reports whether every running worker stamped within maxAge and at
// least one worker is running. It is what /healthz SchedulerAlive needs
// (maxAge = 2 x polling.fast).
func Alive(maxAge time.Duration) bool {
	h := Heartbeat()
	return !h.IsZero() && time.Since(h) < maxAge
}

// beatPacer stamps the heartbeat before each paced request.
type beatPacer struct {
	b     *beat
	inner Pacer
}

func (p beatPacer) Wait(ctx context.Context) error {
	p.b.touch()
	return p.inner.Wait(ctx)
}
