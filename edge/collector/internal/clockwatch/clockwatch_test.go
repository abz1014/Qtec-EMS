package clockwatch

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

type rec struct {
	mu     sync.Mutex
	events []model.Event
}

func (r *rec) Enqueue(b model.Batch) {
	r.mu.Lock()
	r.events = append(r.events, b.Events...)
	r.mu.Unlock()
}

func (r *rec) n() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.events)
}

type fake struct {
	mu   sync.Mutex
	wall time.Time
	mono time.Duration
}

func (f *fake) clock() (time.Time, time.Duration) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.wall, f.mono
}

func (f *fake) advance(d time.Duration) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.wall = f.wall.Add(d)
	f.mono += d
}

func TestNoJump(t *testing.T) {
	f := &fake{wall: time.Now()}
	r := &rec{}
	w := New(r, nil, Options{Clock: f.clock})
	assert.False(t, w.Check())
	for range 5 {
		f.advance(5 * time.Second)
		assert.False(t, w.Check())
	}
	f.advance(5*time.Second + 1500*time.Millisecond) // under threshold
	assert.False(t, w.Check())
	assert.Equal(t, 0, r.n())
}

func TestJumpEmitsOneEvent(t *testing.T) {
	f := &fake{wall: time.Now()}
	r := &rec{}
	w := New(r, nil, Options{Clock: f.clock})
	w.Check()
	f.advance(5 * time.Second)
	f.wall = f.wall.Add(5 * time.Second) // wall jumps forward 5 s
	assert.True(t, w.Check())
	f.advance(5 * time.Second)
	assert.False(t, w.Check(), "baseline resets after a jump")
	require.Equal(t, 1, r.n())
	ev := r.events[0]
	assert.Equal(t, model.EventClockJump, ev.Kind)
	assert.Nil(t, ev.DeviceID)
	assert.Equal(t, "5000", ev.Detail["delta_ms"])

	f.advance(5 * time.Second)
	f.wall = f.wall.Add(-8 * time.Second) // backwards
	assert.True(t, w.Check())
	assert.Equal(t, "-8000", r.events[1].Detail["delta_ms"])
}

func TestRunWithInjectedTick(t *testing.T) {
	f := &fake{wall: time.Now()}
	r := &rec{}
	tick := make(chan time.Time)
	w := New(r, nil, Options{Clock: f.clock, Tick: tick})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { w.Run(ctx); close(done) }()
	f.advance(5 * time.Second) // racy read vs Run's baseline is avoided: unbuffered send syncs below
	tick <- time.Now()
	tick <- time.Now()
	cancel()
	<-done
	assert.Equal(t, 0, r.n())
}
