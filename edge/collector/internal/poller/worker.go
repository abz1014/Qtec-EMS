package poller

import (
	"context"
	"log/slog"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/live"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/metrics"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
)

// Defaults used when a WorkerConfig field is zero.
const (
	DefaultFast       = 2 * time.Second
	DefaultSlow       = 60 * time.Second
	DefaultBackoffMin = time.Second
	DefaultBackoffMax = 30 * time.Second

	// DefaultOfflineAfterCycles is how many failed poll cycles in a row mark a
	// device offline (owner answer 95).
	DefaultOfflineAfterCycles = 3
	// DefaultLineDownProbeInterval is how often a line whose meters are all
	// offline is checked (owner answer 99).
	DefaultLineDownProbeInterval = 30 * time.Second

	configErrLogEvery = 10 * time.Minute
)

// Enqueuer receives the rows a worker produces. Enqueue must not block.
type Enqueuer interface {
	Enqueue(model.Batch)
}

// WorkerConfig tunes one connection worker.
type WorkerConfig struct {
	Fast              time.Duration // fast block interval (default 2 s)
	Slow              time.Duration // slow block interval, wall-clock aligned (default 60 s)
	Retries           int           // retries per request after timeout or connection error
	InterRequestDelay time.Duration // minimum gap between two requests on the connection
	// Timeout is the per-request timeout. It is applied by the driver the
	// caller built; the worker only reports it in log lines.
	Timeout time.Duration
	// BackoffMin and BackoffMax bound the reconnect backoff after consecutive
	// connection failures (default 1 s and 30 s).
	BackoffMin time.Duration
	BackoffMax time.Duration
	// OfflineProbeInterval is how often a device that stopped answering is
	// probed (one request, no retries). 0 or anything below Fast means every
	// fast cycle, which is the behaviour before D-5. On a shared RS-485 line
	// every probe of a dead meter holds the line for a whole timeout, so a
	// larger value gives the healthy meters their time back.
	OfflineProbeInterval time.Duration
	// OfflineAfterCycles is the number of failed poll cycles in a row after
	// which a device is marked offline (default 3). A cycle fails when the
	// device's first block gets no answer after its retries.
	OfflineAfterCycles int
	// LineDownProbeInterval is the probe interval of every device on a line
	// where all enabled devices (two or more) are offline (default 30 s). It
	// never makes probing faster than OfflineProbeInterval.
	LineDownProbeInterval time.Duration
}

func (c *WorkerConfig) setDefaults() {
	if c.Fast <= 0 {
		c.Fast = DefaultFast
	}
	if c.Slow <= 0 {
		c.Slow = DefaultSlow
	}
	if c.OfflineAfterCycles < 1 {
		c.OfflineAfterCycles = DefaultOfflineAfterCycles
	}
	if c.LineDownProbeInterval <= 0 {
		c.LineDownProbeInterval = DefaultLineDownProbeInterval
	}
	if c.BackoffMin <= 0 {
		c.BackoffMin = DefaultBackoffMin
	}
	if c.BackoffMax < c.BackoffMin {
		c.BackoffMax = max(DefaultBackoffMax, c.BackoffMin)
	}
}

// Worker polls every device of one connection from a single goroutine, so at
// most one request is in flight on the connection.
type Worker struct {
	conn     registry.Connection
	reader   driver.Reader
	br       *BlockReader
	cache    *live.Cache
	counters *quality.CounterTracker
	sink     Enqueuer
	cfg      WorkerConfig
	log      *slog.Logger

	states    map[string]*quality.DeviceState
	partial   map[string]*partialRead
	silent    map[string]bool // device -> paused: only its first block is read
	sched     *scheduler
	hb        beat
	lineDown  bool      // every enabled device on the connection is offline (two or more)
	lineSince time.Time // when lineDown began
	connFails int       // consecutive connection-level failures
	exempt    time.Time // tasks due before this are not counted as overruns (backoff)
	lastCfgLg map[string]time.Time
}

// NewWorker builds a worker for conn. It takes ownership of reader and closes
// it when Run returns. cache, counters and sink may be shared between workers.
func NewWorker(conn registry.Connection, reader driver.Reader, cache *live.Cache,
	counters *quality.CounterTracker, sink Enqueuer, cfg WorkerConfig, log *slog.Logger) *Worker {
	cfg.setDefaults()
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	w := &Worker{
		conn: conn, reader: reader, cache: cache, counters: counters, sink: sink, cfg: cfg,
		log:       log.With("connection", conn.Config.ID),
		states:    make(map[string]*quality.DeviceState, len(conn.Devices)),
		partial:   make(map[string]*partialRead, len(conn.Devices)),
		silent:    make(map[string]bool, len(conn.Devices)),
		lastCfgLg: map[string]time.Time{},
	}
	pacer := beatPacer{b: &w.hb, inner: NewPacer(cfg.InterRequestDelay)}
	w.br = NewBlockReader(reader, cfg.Retries, pacer, conn.Config.ID)
	for _, d := range conn.Devices {
		w.states[d.ID] = quality.NewDeviceState(d.ID)
		w.partial[d.ID] = newPartialRead()
	}
	return w
}

// Heartbeat returns when this worker last made progress.
func (w *Worker) Heartbeat() time.Time { return w.hb.last() }

// Run polls until ctx is done, then closes the reader and returns nil.
func (w *Worker) Run(ctx context.Context) error {
	registerBeat(&w.hb)
	defer unregisterBeat(&w.hb)
	defer func() { _ = w.reader.Close() }()

	w.sched = newScheduler(w.conn.Devices, w.cfg.Fast, w.cfg.Slow, time.Now())
	w.reportLineAtStart()
	for {
		w.hb.touch()
		t := w.sched.peek()
		if t == nil { // nothing to poll
			<-ctx.Done()
			return nil
		}
		if !w.sleepUntil(ctx, t.due) {
			return nil
		}
		at := time.Now()
		w.sched.pop()
		w.runTask(ctx, t, at)
		if ctx.Err() != nil {
			return nil
		}
	}
}

// sleepUntil waits for the given time, beating at least every Fast/2. It
// returns false if ctx ended first.
func (w *Worker) sleepUntil(ctx context.Context, until time.Time) bool {
	step := max(w.cfg.Fast/2, time.Millisecond)
	for {
		d := time.Until(until)
		if d <= 0 {
			return ctx.Err() == nil
		}
		tm := time.NewTimer(min(d, step))
		select {
		case <-ctx.Done():
			tm.Stop()
			return false
		case <-tm.C:
		}
		w.hb.touch()
	}
}

// backoff is the wait after n consecutive connection failures: BackoffMin
// doubling up to BackoffMax.
func (w *Worker) backoff(n int) time.Duration {
	d := w.cfg.BackoffMin
	for i := 1; i < n && d < w.cfg.BackoffMax; i++ {
		d *= 2
	}
	return min(d, w.cfg.BackoffMax)
}

func (w *Worker) runTask(ctx context.Context, t *task, at time.Time) {
	dev, blk := t.dev, t.blk
	st := w.states[dev.ID]
	interval := w.cfg.Fast
	if t.slow() {
		interval = w.cfg.Slow
	}
	first := len(dev.Blocks) > 0 && dev.Blocks[0] == blk

	if (st.State() == quality.StateOffline || st.Failing()) && !first {
		// Offline, or failing its first block this cycle: only the first block
		// is probed (no more timeouts on a silent device). Others are skipped, but
		// slow counter blocks still record explicit comm_fail gaps.
		if b := w.commFailCounters(dev, blk, model.Now()); b.Len() > 0 {
			w.sink.Enqueue(b)
		}
		t.again = t.slow() && st.State() != quality.StateOffline && dev.Blocks[0].Rate == config.RateFast
		w.reschedule(t, at, interval, t.slow())
		return
	}
	if w.silent[dev.ID] && !first {
		// Held until the next read of the first block says whether the meter is there.
		w.sched.hold(t)
		return
	}
	probe := st.State() == quality.StateOffline

	t.again = false
	data, out := w.br.Read(ctx, dev, blk, probe)
	if ctx.Err() != nil {
		return
	}

	var batch model.Batch
	switch {
	case out.CommFail:
		batch = w.processCommFail(dev, blk, out, probe)
	default:
		batch = w.processRead(dev, blk, data, out, interval)
	}
	// a lost connection is communication, not a register problem
	if out.Reason != ReasonConnection {
		batch.Events = append(batch.Events, w.partialEvents(dev, blk, out.CommFail || out.Err != nil)...)
	} else {
		batch.Events = append(batch.Events, w.partialOffline()...)
	}
	if ev := w.lineEvent(); ev != nil {
		batch.Events = append(batch.Events, *ev)
	}
	if batch.Len() > 0 {
		w.sink.Enqueue(batch)
	}

	// A register group that has answered before and now gets no answer at all for the first time since
	// means the meter may be gone: it is not asked for more until its first block has been read again
	// (owner answer 3 of 2026-12-26), because each such read would hold the line for all its timeouts.
	// A group that never answered, or is already failing, starts no pause (owner answer 1 of
	// 2026-12-29): it would make the meter's good groups wait every slow interval. Only where the first
	// block is fast, else good blocks could wait a whole slow interval.
	switch {
	case first:
		delete(w.silent, dev.ID)
		w.sched.release(dev)
		if !out.CommFail {
			w.sched.expediteAgain(dev, time.Now())
		}
	case out.CommFail && out.Reason == ReasonTimeout && dev.Blocks[0].Rate == config.RateFast:
		if p := w.partial[dev.ID]; p.answered[blk.Name] && p.fails[blk.Name] == 1 {
			w.silent[dev.ID] = true
			t.again = t.slow() // it is read again after the pause
		}
	}

	// A device that just came back: re-read its slow blocks now so demand and
	// counters do not show comm_fail for up to a whole slow interval.
	if probe && !out.CommFail {
		w.sched.expedite(dev, time.Now())
	}

	// Next due time: an offline device is probed once per fast cycle (or once
	// per OfflineProbeInterval when that is set longer).
	aligned := t.slow()
	if st.State() == quality.StateOffline && first {
		interval, aligned = max(w.cfg.Fast, w.cfg.OfflineProbeInterval), false
		if w.lineDown {
			interval = max(interval, w.cfg.LineDownProbeInterval)
		}
	}
	w.reschedule(t, at, interval, aligned)

	if out.CommFail && out.Reason == ReasonConnection {
		w.connFails++
		d := w.backoff(w.connFails)
		w.log.Warn("connection failed, backing off", "device", dev.ID, "failures", w.connFails, "wait", d)
		if !w.sleepUntil(ctx, time.Now().Add(d)) {
			return
		}
		w.exempt = time.Now()
	} else {
		w.connFails = 0
	}
}

// lineEvent compares the device states with the line state and returns the
// line_down or line_restored event for a change, else nil. A line is down when
// it has two or more enabled devices and all of them are offline: with one
// meter there is nothing to tell a dead meter from a dead line, so that case
// stays an ordinary meter-offline.
func (w *Worker) lineEvent() *model.Event {
	if len(w.conn.Devices) < 2 {
		return nil
	}
	down := true
	for _, d := range w.conn.Devices {
		if w.states[d.ID].State() != quality.StateOffline {
			down = false
			break
		}
	}
	if down == w.lineDown {
		return nil
	}
	w.lineDown = down
	now := model.Now()
	ids := make([]any, 0, len(w.conn.Devices))
	for _, d := range w.conn.Devices {
		ids = append(ids, d.ID)
	}
	if down {
		w.lineSince = now
		w.log.Warn("line down: every device on the connection is offline", "devices", len(ids))
		ev := model.NewEvent(model.EventLineDown, nil, map[string]any{
			"connection": w.conn.Config.ID, "devices": ids,
		})
		ev.Time = now
		return &ev
	}
	w.log.Info("line restored: a device answers again")
	ev := model.NewEvent(model.EventLineRestored, nil, map[string]any{
		"connection": w.conn.Config.ID, "down_ms": max(now.Sub(w.lineSince).Milliseconds(), 0),
	})
	ev.Time = now
	return &ev
}

// reportLineAtStart tells the API that this collector does not know the line
// to be down: a line_down alarm the previous run left open (the collector
// restarted, for example after a power cut, while the line came back) would
// otherwise never get its line_restored. If the line is in fact still down,
// line_down follows after the usual failed cycles.
func (w *Worker) reportLineAtStart() {
	if len(w.conn.Devices) < 2 {
		return
	}
	ev := model.NewEvent(model.EventLineRestored, nil, map[string]any{
		"connection": w.conn.Config.ID, "start": true,
	})
	w.sink.Enqueue(model.Batch{Events: []model.Event{ev}})
}

func (w *Worker) reschedule(t *task, at time.Time, interval time.Duration, aligned bool) {
	due := t.due
	if w.sched.reschedule(t, at, interval, aligned) && !due.Before(w.exempt) {
		metrics.PollOverrun.WithLabelValues(w.conn.Config.ID).Inc()
		w.log.Debug("poll overrun, skipping ahead", "device", t.dev.ID, "block", t.blk.Name,
			"late", at.Sub(due), "interval", interval)
	}
}
