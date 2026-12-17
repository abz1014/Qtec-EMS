package app

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type fakeBeater struct {
	mu    sync.Mutex
	calls []bool // the `started` flag of each beat
	fail  bool
	// failFirst makes the next n beats fail, then they succeed
	failFirst int
}

func (f *fakeBeater) Beat(_ context.Context, _ string, started bool) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, started)
	if f.failFirst > 0 {
		f.failFirst--
		return errors.New("database down")
	}
	if f.fail {
		return errors.New("database down")
	}
	return nil
}

func (f *fakeBeater) snapshot() []bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]bool(nil), f.calls...)
}

func newTestApp() *App {
	return &App{log: slog.New(slog.NewTextHandler(io.Discard, nil))}
}

func TestHeartbeatStartsThenBeats(t *testing.T) {
	f := &fakeBeater{}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { newTestApp().runHeartbeat(ctx, f, 10*time.Millisecond); close(done) }()
	require.Eventually(t, func() bool { return len(f.snapshot()) >= 3 }, 2*time.Second, 5*time.Millisecond)
	cancel()
	<-done
	calls := f.snapshot()
	assert.True(t, calls[0], "the first beat marks a start")
	for _, started := range calls[1:] {
		assert.False(t, started, "later beats are plain beats")
	}
}

func TestHeartbeatFailureNeverStopsTheLoop(t *testing.T) {
	f := &fakeBeater{fail: true}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { newTestApp().runHeartbeat(ctx, f, 10*time.Millisecond); close(done) }()
	require.Eventually(t, func() bool { return len(f.snapshot()) >= 3 }, 2*time.Second, 5*time.Millisecond)
	cancel()
	<-done
}

func TestHeartbeatRepeatsStartUntilStored(t *testing.T) {
	f := &fakeBeater{failFirst: 2}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { newTestApp().runHeartbeat(ctx, f, 10*time.Millisecond); close(done) }()
	require.Eventually(t, func() bool { return len(f.snapshot()) >= 5 }, 2*time.Second, 5*time.Millisecond)
	cancel()
	<-done
	calls := f.snapshot()
	// two failed beats and the first stored one all carry "started"; later beats are plain
	assert.Equal(t, []bool{true, true, true}, calls[:3])
	for _, started := range calls[3:] {
		assert.False(t, started)
	}
}
