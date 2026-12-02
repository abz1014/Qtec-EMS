package app

import (
	"context"
	"log/slog"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/buffer"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/poller"
)

type wdHarness struct {
	w      *watchdog
	hb     time.Time
	now    time.Time
	exits  []error
	events []model.Event
}

func newWD() *wdHarness {
	h := &wdHarness{now: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)}
	h.hb = h.now
	h.w = &watchdog{
		Threshold: 20 * time.Second,
		Hold:      30 * time.Second,
		Heartbeat: func() time.Time { return h.hb },
		Now:       func() time.Time { return h.now },
		Log:       slog.New(slog.DiscardHandler),
		Enqueue:   func(b model.Batch) { h.events = append(h.events, b.Events...) },
		Exit:      func(err error) { h.exits = append(h.exits, err) },
	}
	return h
}

// advance moves the clock by d in 2 s steps, checking at each step.
func (h *wdHarness) advance(d time.Duration) {
	for t := time.Duration(0); t < d; t += 2 * time.Second {
		h.now = h.now.Add(2 * time.Second)
		h.w.Check(h.now)
	}
}

func TestWatchdogFiresAfterHold(t *testing.T) {
	h := newWD()
	h.advance(20 * time.Second) // age reaches threshold, not above
	assert.Empty(t, h.exits)
	h.advance(28 * time.Second) // stalled for < 30 s
	assert.Empty(t, h.exits)
	h.advance(10 * time.Second)
	require.Len(t, h.exits, 1)
	assert.ErrorIs(t, h.exits[0], ErrWatchdog)
	require.Len(t, h.events, 1)
	assert.Equal(t, model.EventWatchdogRestart, h.events[0].Kind)
	h.advance(60 * time.Second)
	assert.Len(t, h.exits, 1, "fires once")
}

func TestWatchdogBriefStallsDoNotFire(t *testing.T) {
	h := newWD()
	for range 5 {
		h.advance(40 * time.Second) // stale for ~20 s, then recovers
		h.hb = h.now
		h.w.Check(h.now)
	}
	assert.Empty(t, h.exits)
	assert.Empty(t, h.events)
}

func TestWatchdogNoHeartbeatYet(t *testing.T) {
	h := newWD()
	h.hb = time.Time{}
	h.advance(10 * time.Minute)
	assert.Empty(t, h.exits)
}

func TestWatchdogDisabledNeverStarts(t *testing.T) {
	sim := startSim(t)
	cfg := testConfig(t, sim)
	cfg.Polling.WatchdogFactor = 0
	a, err := New(cfg, Options{SkipHealth: true})
	require.NoError(t, err)
	called := false
	a.watchdogExit = func(error) { called = true }
	a.watchdogHold = time.Millisecond
	var wg sync.WaitGroup
	a.startWatchdog(&wg, context.Background(), func(error) { called = true })
	wg.Wait() // would block forever if a goroutine had been started
	assert.False(t, called)
	require.NoError(t, a.buf.Close())
}

// blockingReader never answers and ignores ctx, like a wedged driver.
type blockingReader struct{ release chan struct{} }

func (r blockingReader) ReadRegisters(context.Context, uint8, driver.FunctionCode, uint16, uint16) ([]uint16, error) {
	<-r.release
	return nil, net.ErrClosed
}
func (blockingReader) Close() error { return nil }

func TestRunReturnsErrWatchdogWhenWorkerStuck(t *testing.T) {
	sim := startSim(t)
	cfg := testConfig(t, sim)
	cfg.Polling.Fast = 100 * time.Millisecond
	cfg.Polling.Slow = time.Second
	cfg.Polling.WatchdogFactor = 3
	a, err := New(cfg, Options{SkipHealth: true})
	require.NoError(t, err)
	a.watchdogHold = 500 * time.Millisecond

	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	require.NotEmpty(t, a.reg.Connections)
	a.workers = []*poller.Worker{poller.NewWorker(a.reg.Connections[0], blockingReader{release},
		a.cache, a.counters, a.sink, poller.WorkerConfig{
			Fast: cfg.Polling.Fast, Slow: cfg.Polling.Slow, Retries: 0, Timeout: time.Second,
		}, nil)}

	done := make(chan error, 1)
	go func() { done <- a.Run(context.Background()) }()
	select {
	case err := <-done:
		assert.ErrorIs(t, err, ErrWatchdog)
	case <-time.After(15 * time.Second):
		t.Fatal("Run did not return after the stall")
	}
	b, err := buffer.Open(cfg.Buffer.Path, 1<<30)
	require.NoError(t, err)
	t.Cleanup(func() { _ = b.Close() })
	assert.GreaterOrEqual(t, b.Stats().Events, 3, "service_start, watchdog_restart, service_stop")
}
