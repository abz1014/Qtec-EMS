// Package clockwatch detects wall-clock jumps by comparing the wall-clock
// delta with the monotonic delta between two checks.
package clockwatch

import (
	"context"
	"log/slog"
	"strconv"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

// Defaults.
const (
	DefaultInterval  = 5 * time.Second
	DefaultThreshold = 2 * time.Second
)

// Enqueuer receives clock_jump events. Enqueue must not block.
type Enqueuer interface {
	Enqueue(model.Batch)
}

// Clock returns the wall time and a monotonic offset from an arbitrary fixed origin.
type Clock func() (wall time.Time, mono time.Duration)

// Options tunes a Watcher; zero values select the defaults.
type Options struct {
	Interval  time.Duration
	Threshold time.Duration
	// Clock replaces the system clock (tests).
	Clock Clock
	// Tick replaces the interval ticker (tests).
	Tick <-chan time.Time
}

// Watcher emits clock_jump events.
type Watcher struct {
	enq       Enqueuer
	log       *slog.Logger
	opts      Options
	prevWall  time.Time
	prevMono  time.Duration
	haveFirst bool
}

// New returns a Watcher. log may be nil.
func New(enq Enqueuer, log *slog.Logger, opts Options) *Watcher {
	if opts.Interval <= 0 {
		opts.Interval = DefaultInterval
	}
	if opts.Threshold <= 0 {
		opts.Threshold = DefaultThreshold
	}
	if opts.Clock == nil {
		start := time.Now()
		opts.Clock = func() (time.Time, time.Duration) {
			n := time.Now()
			return n.Round(0), n.Sub(start) // Sub uses the monotonic reading
		}
	}
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	return &Watcher{enq: enq, log: log, opts: opts}
}

// Check compares the clocks with the previous call and reports whether a jump
// was detected (and enqueued). The first call only records the baseline.
func (w *Watcher) Check() bool {
	wall, mono := w.opts.Clock()
	defer func() { w.prevWall, w.prevMono, w.haveFirst = wall, mono, true }()
	if !w.haveFirst {
		return false
	}
	diff := wall.Sub(w.prevWall) - (mono - w.prevMono)
	if diff < 0 {
		if -diff <= w.opts.Threshold {
			return false
		}
	} else if diff <= w.opts.Threshold {
		return false
	}
	w.log.Warn("system clock jump detected", "delta_ms", diff.Milliseconds())
	w.enq.Enqueue(model.Batch{Events: []model.Event{
		model.NewEvent(model.EventClockJump, nil, map[string]any{
			"delta_ms": strconv.FormatInt(diff.Milliseconds(), 10),
		}),
	}})
	return true
}

// Run checks at every tick until ctx is done.
func (w *Watcher) Run(ctx context.Context) {
	tick := w.opts.Tick
	if tick == nil {
		t := time.NewTicker(w.opts.Interval)
		defer t.Stop()
		tick = t.C
	}
	w.Check() // baseline
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick:
			w.Check()
		}
	}
}
