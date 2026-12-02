package app

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/poller"
)

// ErrWatchdog is returned by App.Run when the stall watchdog fired. The
// service wrapper treats any non-nil Run error that was not requested by a
// stop as fatal and exits non-zero, so Windows service recovery restarts the
// collector.
var ErrWatchdog = errors.New("app: poll scheduler stalled (watchdog)")

// DefaultWatchdogHold is how long the scheduler heartbeat must stay older than
// the threshold, continuously, before the watchdog fires.
const DefaultWatchdogHold = 30 * time.Second

// watchdog detects a stalled poll scheduler: the oldest worker heartbeat is
// older than Threshold continuously for at least Hold. Workers stamp the
// heartbeat on every scheduler iteration and before every request, so a
// healthy-but-slow device never trips it; only a stuck worker does. It never
// fires before the first heartbeat exists (no workers running yet).
type watchdog struct {
	Threshold time.Duration
	Hold      time.Duration
	Heartbeat func() time.Time // zero time: no worker running
	Now       func() time.Time
	Log       *slog.Logger
	Enqueue   func(model.Batch) // best effort; may be nil
	// Exit is called once with ErrWatchdog. The shutdown it triggers (in Run)
	// flushes the queued event to the sink within its own bounded close.
	Exit func(error)

	mu           sync.Mutex
	stalledSince time.Time
	fired        bool
}

// Check evaluates one observation at now and reports whether the watchdog
// fired on this call. It fires at most once.
func (w *watchdog) Check(now time.Time) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.fired {
		return false
	}
	hb := w.Heartbeat()
	age := now.Sub(hb)
	if hb.IsZero() || age <= w.Threshold {
		w.stalledSince = time.Time{}
		return false
	}
	if w.stalledSince.IsZero() {
		w.stalledSince = now
	}
	stalled := now.Sub(w.stalledSince)
	if stalled < w.Hold {
		return false
	}
	w.fired = true

	w.Log.Error("poll scheduler stalled; exiting so the service manager restarts the collector",
		"heartbeat_age", age.String(), "threshold", w.Threshold.String(), "stalled_for", stalled.String(),
		"last_heartbeat", hb.UTC().Format(time.RFC3339Nano))
	if w.Enqueue != nil {
		w.Enqueue(model.Batch{Events: []model.Event{
			model.NewEvent(model.EventWatchdogRestart, nil, map[string]any{
				"heartbeat_age_ms": age.Milliseconds(),
				"threshold_ms":     w.Threshold.Milliseconds(),
				"stalled_for_ms":   stalled.Milliseconds(),
			}),
		}})
	}
	w.Exit(ErrWatchdog)
	return true
}

// Run checks every interval until ctx is done or the watchdog has fired.
func (w *watchdog) Run(ctx context.Context, interval time.Duration) {
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if w.Check(w.Now()) {
				return
			}
		}
	}
}

// startWatchdog launches the stall watchdog when polling.watchdog_factor > 0.
// By default a stall cancels the run with ErrWatchdog as the cause; Run then
// shuts down in order (the watchdog_restart event is flushed by the sink's
// bounded close; workers stuck in I/O are abandoned after workerStopWait).
func (a *App) startWatchdog(wg *sync.WaitGroup, ctx context.Context, cancel context.CancelCauseFunc) {
	factor := a.cfg.Polling.WatchdogFactor
	if factor <= 0 {
		return
	}
	hold := a.watchdogHold
	if hold <= 0 {
		hold = DefaultWatchdogHold
	}
	exit := a.watchdogExit
	if exit == nil {
		exit = cancel
	}
	w := &watchdog{
		Threshold: time.Duration(factor) * a.cfg.Polling.Fast,
		Hold:      hold,
		Heartbeat: poller.Heartbeat,
		Now:       time.Now,
		Log:       a.log,
		Enqueue:   a.sink.Enqueue,
		Exit:      exit,
	}
	wg.Go(func() { w.Run(ctx, a.cfg.Polling.Fast) })
}
