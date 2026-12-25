// Package sink is the collector's write path: a non-blocking in-memory queue,
// a flush loop that writes to PostgreSQL, routing of rows into the SQLite
// buffer during database outages, and an oldest-first backfill of the buffer
// once the database is back.
//
// # No energy data lost
//
//   - Enqueue never blocks on I/O (mutex plus slice append).
//   - A batch is only dropped from memory after it was committed to the
//     database or appended to the buffer. If both fail the rows stay in the
//     memory queue (bounded by Config.MemQueueMax) and are retried.
//   - When the memory queue overflows, the oldest samples go first, then
//     1-minute aggregates, then events; counters are the last resort. Anything
//     beyond samples is logged at error level.
//   - Replays are idempotent: every row has a deterministic key (tag, time) or
//     (event id, time) and the database ignores duplicates (ON CONFLICT DO
//     NOTHING). A crash between a committed Write and the buffer Ack, a failed
//     Ack, or a Write that committed but whose acknowledgement was lost
//     therefore only causes the rows to be written again, never duplicated.
//     For the same reason live and backfill writes need no ordering coupling.
//   - Config sync (Backend.Sync) runs after every successful Ping that follows
//     an outage (and at the first connection), before any Write; the sink
//     does not write to the database until it succeeded.
package sink

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/buffer"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/metrics"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
)

// Store is the database side of the sink. It is satisfied by storage.Backend.
type Store interface {
	Ping(ctx context.Context) error
	Sync(ctx context.Context, spec storage.SyncSpec) error
	Write(ctx context.Context, b model.Batch, path storage.Path) (storage.WriteResult, error)
	// Classify is storage.Backend.Classify.
	Classify(err error) (transient bool, code string)
}

// Buffer is the SQLite outage buffer. It is satisfied by *buffer.Buffer.
type Buffer interface {
	Append(ctx context.Context, b model.Batch) (buffer.Evicted, error)
	Peek(ctx context.Context, limit int) (model.Batch, int64, error)
	Ack(ctx context.Context, upToID int64) error
	Stats() buffer.Stats
}

// Config tunes the sink. Zero values select the defaults.
type Config struct {
	// BatchSize is the number of rows per database write and the queue length
	// that triggers an early flush (default 500).
	BatchSize int
	// FlushInterval is the flush period (default 2 s).
	FlushInterval time.Duration
	// RetryInterval is the minimum time between database reconnect attempts
	// (default 10 s).
	RetryInterval time.Duration
	// MemQueueMax caps the rows held in memory (default 50000).
	MemQueueMax int
	// BackfillChunk is the number of buffered rows replayed per write (default 1000).
	BackfillChunk int
	// CloseTimeout bounds Close (default 5 s).
	CloseTimeout time.Duration
	// DeadLetterPath is the JSON-lines file receiving rows the database
	// permanently rejects (e.g. a data exception). Empty means log only; the
	// caller normally derives it from the buffer directory.
	DeadLetterPath string
}

func (c *Config) applyDefaults() {
	if c.BatchSize <= 0 {
		c.BatchSize = 500
	}
	if c.FlushInterval <= 0 {
		c.FlushInterval = 2 * time.Second
	}
	if c.RetryInterval <= 0 {
		c.RetryInterval = 10 * time.Second
	}
	if c.MemQueueMax <= 0 {
		c.MemQueueMax = 50000
	}
	if c.BackfillChunk <= 0 {
		c.BackfillChunk = 1000
	}
	if c.CloseTimeout <= 0 {
		c.CloseTimeout = 5 * time.Second
	}
}

// Stats is a snapshot of sink counters, mainly for tests and diagnostics.
type Stats struct {
	// Enqueued is the number of rows accepted by Enqueue (including internal
	// buffer_eviction events and aggregates).
	Enqueued int64
	// EnqueuedAggregates is the part of Enqueued that are 1-minute aggregates.
	EnqueuedAggregates int64
	// WrittenAggregates counts aggregates handed to successful database
	// writes (live and backfill; rows the database already had included).
	WrittenAggregates int64
	// BufferedAggregates counts aggregates appended to the SQLite buffer.
	BufferedAggregates int64
	// DroppedMemAggregates counts aggregates dropped by memory queue overflow.
	DroppedMemAggregates int64
	// DeadLetteredAggregates is the part of DeadLettered that are aggregates.
	DeadLetteredAggregates int64
	// DroppedInvalidAggregates is the part of DroppedStale that are aggregates
	// failing model.Aggregate.Valid (e.g. stale quality, bad bucket).
	DroppedInvalidAggregates int64
	// WrittenLive and WrittenBackfill count rows handed to successful database
	// writes (rows the database already had are included).
	WrittenLive, WrittenBackfill int64
	// Buffered is the number of rows appended to the SQLite buffer.
	Buffered int64
	// DroppedStale counts rows rejected for a non-persistable quality or, for
	// aggregates, for failing validation.
	DroppedStale int64
	// DroppedMemSamples/Counters/Events count rows dropped by memory queue overflow.
	DroppedMemSamples, DroppedMemCounters, DroppedMemEvents int64
	// DeadLettered counts rows the database permanently rejected.
	DeadLettered int64
	// DroppedClosed counts rows enqueued after Close.
	DroppedClosed int64
	// Syncs counts successful config syncs.
	Syncs int64
	// QueueLen is the current number of rows in the memory queue.
	QueueLen int
	// DBUp mirrors DBUp.
	DBUp bool
}

// Sink queues rows and persists them. Create it with New.
type Sink struct {
	st   Store
	buf  Buffer
	cfg  Config
	spec storage.SyncSpec
	log  *slog.Logger

	mu       sync.Mutex // guards queue, closed, dropLogAt, stats counters below
	queue    model.Batch
	closed   bool
	dropLog  time.Time
	counters Stats

	wake   chan struct{} // flush trigger (queue reached BatchSize)
	bfWake chan struct{} // backfill trigger

	flushMu sync.Mutex // serialises flushes (run loop and Close)

	stateMu     sync.Mutex // guards lastAttempt, insecureMsg, insecureLog
	lastAttempt time.Time
	insecureMsg string
	insecureLog time.Time
	up          atomic.Bool
	bufOK       atomic.Bool

	runMu   sync.Mutex
	cancel  context.CancelFunc
	runDone chan struct{}

	quit     chan struct{} // closed by Close: the run loop finishes its flush, then exits
	quitOnce sync.Once
}

// New creates a sink. The logger may be nil.
func New(st Store, buf Buffer, cfg Config, spec storage.SyncSpec, log *slog.Logger) *Sink {
	cfg.applyDefaults()
	if log == nil {
		log = slog.Default()
	}
	s := &Sink{
		st: st, buf: buf, cfg: cfg, spec: spec, log: log,
		wake: make(chan struct{}, 1), bfWake: make(chan struct{}, 1), quit: make(chan struct{}),
	}
	s.bufOK.Store(true)
	metrics.DBUp.Set(0)
	return s
}

// DBUp reports whether the database is currently considered reachable and
// config-synced.
func (s *Sink) DBUp() bool { return s.up.Load() }

// BufferWritable reports whether the last buffer operation (Append, Peek or
// Ack) succeeded.
func (s *Sink) BufferWritable() bool { return s.bufOK.Load() }

// Stats returns a snapshot of the sink counters.
func (s *Sink) Stats() Stats {
	s.mu.Lock()
	st := s.counters
	st.QueueLen = s.queue.Len()
	s.mu.Unlock()
	st.DBUp = s.DBUp()
	return st
}

// Enqueue adds rows to the memory queue. It never blocks on I/O and the
// caller may reuse b afterwards. Rows with a non-persistable quality (stale or
// unknown) and invalid aggregates are dropped, logged and counted, never
// written.
func (s *Sink) Enqueue(b model.Batch) {
	var in model.Batch
	var stale int
	if len(b.Samples) > 0 {
		in.Samples = make([]model.Sample, 0, len(b.Samples))
		for _, r := range b.Samples {
			if r.Quality.Persistable() {
				in.Samples = append(in.Samples, r)
			} else {
				stale++
			}
		}
	}
	if len(b.Counters) > 0 {
		in.Counters = make([]model.CounterReading, 0, len(b.Counters))
		for _, r := range b.Counters {
			if r.Quality.Persistable() {
				in.Counters = append(in.Counters, r)
			} else {
				stale++
			}
		}
	}
	var badAgg int
	if len(b.Aggregates) > 0 {
		in.Aggregates = make([]model.Aggregate, 0, len(b.Aggregates))
		for _, a := range b.Aggregates {
			if a.Valid() == nil {
				in.Aggregates = append(in.Aggregates, a)
			} else {
				stale++
				badAgg++
			}
		}
	}
	in.Events = append(in.Events, b.Events...)
	if stale > 0 {
		s.log.Warn("sink: dropped rows with non-persistable quality", "rows", stale)
	}
	s.add(in, stale, badAgg)
}

// add appends already-filtered rows to the queue. badAgg is the part of stale
// that are invalid aggregates.
func (s *Sink) add(in model.Batch, stale, badAgg int) {
	s.mu.Lock()
	s.counters.DroppedStale += int64(stale)
	s.counters.DroppedInvalidAggregates += int64(badAgg)
	if s.closed {
		s.counters.DroppedClosed += int64(in.Len())
		s.mu.Unlock()
		if in.Len() > 0 {
			s.log.Error("sink: rows enqueued after Close were dropped",
				"samples", len(in.Samples), "aggregates", len(in.Aggregates),
				"counters", len(in.Counters), "events", len(in.Events))
		}
		return
	}
	s.counters.Enqueued += int64(in.Len())
	s.counters.EnqueuedAggregates += int64(len(in.Aggregates))
	// Direct appends: the queue slices are owned by the sink, and Batch.Append
	// would copy the whole queue on every Enqueue.
	s.queue.Samples = append(s.queue.Samples, in.Samples...)
	s.queue.Counters = append(s.queue.Counters, in.Counters...)
	s.queue.Aggregates = append(s.queue.Aggregates, in.Aggregates...)
	s.queue.Events = append(s.queue.Events, in.Events...)
	dr := s.capLocked()
	n := s.queue.Len()
	logNow := dr.total() > 0 && time.Since(s.dropLog) >= time.Second
	if logNow {
		s.dropLog = time.Now()
	}
	s.mu.Unlock()

	metrics.RowsEnqueued.WithLabelValues(metrics.TableSample).Add(float64(len(in.Samples)))
	metrics.RowsEnqueued.WithLabelValues(metrics.TableCounter).Add(float64(len(in.Counters)))
	metrics.RowsEnqueued.WithLabelValues(metrics.TableAggregate).Add(float64(len(in.Aggregates)))
	metrics.RowsEnqueued.WithLabelValues(metrics.TableEvent).Add(float64(len(in.Events)))
	s.reportDrops(dr, logNow)
	if n >= s.cfg.BatchSize {
		select {
		case s.wake <- struct{}{}:
		default:
		}
	}
}

type drops struct{ samples, aggregates, counters, events int }

func (d drops) total() int { return d.samples + d.aggregates + d.counters + d.events }

// capLocked enforces MemQueueMax. Oldest samples go first, then aggregates,
// then events, then counters (the last resort). The caller holds s.mu.
func (s *Sink) capLocked() drops {
	var d drops
	over := s.queue.Len() - s.cfg.MemQueueMax
	if over <= 0 {
		return d
	}
	take := func(n int) int {
		if n > over {
			n = over
		}
		over -= n
		return n
	}
	d.samples = take(len(s.queue.Samples))
	s.queue.Samples = dropFront(s.queue.Samples, d.samples)
	d.aggregates = take(len(s.queue.Aggregates))
	s.queue.Aggregates = dropFront(s.queue.Aggregates, d.aggregates)
	d.events = take(len(s.queue.Events))
	s.queue.Events = dropFront(s.queue.Events, d.events)
	d.counters = take(len(s.queue.Counters))
	s.queue.Counters = dropFront(s.queue.Counters, d.counters)
	s.counters.DroppedMemSamples += int64(d.samples)
	s.counters.DroppedMemAggregates += int64(d.aggregates)
	s.counters.DroppedMemEvents += int64(d.events)
	s.counters.DroppedMemCounters += int64(d.counters)
	return d
}

func dropFront[T any](v []T, n int) []T {
	if n == 0 {
		return v
	}
	if n >= len(v) {
		return nil
	}
	// Reslice (O(1)); the dropped prefix is released when append reallocates.
	return v[n:]
}

// reportDrops updates the metric and logs. Memory-queue drops reuse
// ems_buffer_dropped_rows_total{kind} (the metrics package has no dedicated
// collector); the kind label is the table name, as for buffer evictions.
func (s *Sink) reportDrops(d drops, logNow bool) {
	if d.total() == 0 {
		return
	}
	metrics.BufferDroppedRows.WithLabelValues(metrics.TableSample).Add(float64(d.samples))
	metrics.BufferDroppedRows.WithLabelValues(metrics.TableAggregate).Add(float64(d.aggregates))
	metrics.BufferDroppedRows.WithLabelValues(metrics.TableCounter).Add(float64(d.counters))
	metrics.BufferDroppedRows.WithLabelValues(metrics.TableEvent).Add(float64(d.events))
	if !logNow {
		return
	}
	if d.aggregates > 0 || d.counters > 0 || d.events > 0 {
		s.log.Error("sink: memory queue overflow dropped aggregates/counters/events (no samples left)",
			"samples", d.samples, "aggregates", d.aggregates, "counters", d.counters, "events", d.events,
			"max", s.cfg.MemQueueMax)
		return
	}
	s.log.Warn("sink: memory queue overflow dropped oldest samples", "samples", d.samples, "max", s.cfg.MemQueueMax)
}

// take removes and returns the whole queue.
func (s *Sink) take() model.Batch {
	s.mu.Lock()
	defer s.mu.Unlock()
	b := s.queue
	s.queue = model.Batch{}
	return b
}

// requeue puts rows back in front of newer ones (they are older).
func (s *Sink) requeue(b model.Batch) {
	if b.Len() == 0 {
		return
	}
	s.mu.Lock()
	nq := b
	nq.Append(s.queue)
	s.queue = nq
	dr := s.capLocked()
	logNow := dr.total() > 0 && time.Since(s.dropLog) >= time.Second
	if logNow {
		s.dropLog = time.Now()
	}
	s.mu.Unlock()
	s.reportDrops(dr, logNow)
}

func (s *Sink) addCounter(f func(*Stats)) {
	s.mu.Lock()
	f(&s.counters)
	s.mu.Unlock()
}

// Run runs the flush loop and the backfill loop until ctx is cancelled or
// Close is called. It does not flush on exit; call Close for that.
func (s *Sink) Run(ctx context.Context) {
	runCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	s.runMu.Lock()
	s.cancel, s.runDone = cancel, done
	s.runMu.Unlock()
	defer func() {
		cancel()
		close(done)
	}()

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		s.backfillLoop(runCtx)
	}()

	t := time.NewTicker(s.cfg.FlushInterval)
	defer t.Stop()
	for {
		select {
		case <-runCtx.Done():
			wg.Wait()
			return
		case <-s.quit:
			// Close asked for a graceful stop: no flush is in flight here.
			cancel()
			wg.Wait()
			return
		case <-t.C:
		case <-s.wake:
		}
		s.flush(runCtx, runCtx, false)
	}
}

// flush writes the queue to the database (when up) or the buffer. dbCtx
// bounds database work; buffer appends use a context detached from dbCtx's
// cancellation so a shutdown never costs data. force skips the retry-interval
// gate for the reconnect probe.
func (s *Sink) flush(dbCtx, parent context.Context, force bool) {
	s.flushMu.Lock()
	defer s.flushMu.Unlock()

	up := s.ensureUp(dbCtx, force)
	b := s.take()
	if b.Len() == 0 {
		return
	}
	if !up {
		s.toBuffer(parent, b)
		return
	}
	for b.Len() > 0 {
		chunk, rest := splitChunk(b, s.cfg.BatchSize)
		b = rest
		if !s.DBUp() {
			s.toBuffer(parent, chunk)
			continue
		}
		if err := s.writeIsolated(dbCtx, chunk, storage.PathLive); err != nil {
			if dbCtx.Err() == nil {
				s.markDown(err)
			}
			s.toBuffer(parent, chunk)
			continue
		}
		s.addCounter(func(c *Stats) {
			c.WrittenLive += int64(chunk.Len())
			c.WrittenAggregates += int64(len(chunk.Aggregates))
		})
	}
}

func (s *Sink) warnSkipped(res storage.WriteResult) {
	if res.UnknownTags > 0 || res.UnknownEventDevices > 0 {
		s.log.Warn("sink: database skipped rows without tag/device rows",
			"unknown_tags", res.UnknownTags, "unknown_event_devices", res.UnknownEventDevices)
	}
	if res.Held > 0 {
		s.log.Warn("sink: readings of held counters were not stored; run the unit correction", "held_readings", res.Held)
	}
}

// splitChunk takes up to n rows from b in the order samples, aggregates,
// counters, events.
func splitChunk(b model.Batch, n int) (chunk, rest model.Batch) {
	take := func(avail int) int {
		k := min(avail, n)
		n -= k
		return k
	}
	k := take(len(b.Samples))
	chunk.Samples, rest.Samples = b.Samples[:k], b.Samples[k:]
	k = take(len(b.Aggregates))
	chunk.Aggregates, rest.Aggregates = b.Aggregates[:k], b.Aggregates[k:]
	k = take(len(b.Counters))
	chunk.Counters, rest.Counters = b.Counters[:k], b.Counters[k:]
	k = take(len(b.Events))
	chunk.Events, rest.Events = b.Events[:k], b.Events[k:]
	return chunk, rest
}

// ensureUp returns true when the database is up. If it is down it probes
// (Ping, then Sync) at most once per RetryInterval unless force is set.
func (s *Sink) ensureUp(ctx context.Context, force bool) bool {
	if s.DBUp() {
		return true
	}
	s.stateMu.Lock()
	if !force && !s.lastAttempt.IsZero() && time.Since(s.lastAttempt) < s.cfg.RetryInterval {
		s.stateMu.Unlock()
		return false
	}
	s.lastAttempt = time.Now()
	s.stateMu.Unlock()

	if err := s.st.Ping(ctx); err != nil {
		if !s.logInsecure(err) {
			s.log.Debug("sink: database not reachable", "err", err)
		}
		return false
	}
	if err := s.st.Sync(ctx, s.spec); err != nil {
		if !s.logInsecure(err) {
			s.log.Warn("sink: config sync failed", "err", err)
		}
		return false
	}
	s.stateMu.Lock()
	s.insecureMsg = ""
	s.stateMu.Unlock()
	s.addCounter(func(c *Stats) { c.Syncs++ })
	s.up.Store(true)
	metrics.DBUp.Set(1)
	s.log.Info("sink: database up, config synced")
	select {
	case s.bfWake <- struct{}{}:
	default:
	}
	return true
}

// insecureLogEvery is how often an unchanged certificate problem is repeated.
const insecureLogEvery = 10 * time.Minute

// logInsecure logs a certificate or secure-connection problem at error level:
// when it starts, when it changes and then every insecureLogEvery. It reports
// false for any other error.
func (s *Sink) logInsecure(err error) bool {
	if !errors.Is(err, storage.ErrSecureConnection) {
		return false
	}
	// Go puts the time of the attempt into the text of an expired certificate:
	// cut it off, or every retry looks like a new problem.
	key, _, _ := strings.Cut(err.Error(), ": current time")
	s.stateMu.Lock()
	again := key != s.insecureMsg || time.Since(s.insecureLog) >= insecureLogEvery
	if again {
		s.insecureMsg, s.insecureLog = key, time.Now()
	}
	s.stateMu.Unlock()
	if again {
		s.log.Error("sink: DATABASE CERTIFICATE OR SECURE CONNECTION PROBLEM; meters are still read and readings are kept in the local buffer until it is fixed", "err", err)
	}
	return true
}

func (s *Sink) markDown(err error) {
	// ems_db_write_errors_total is incremented by Backend.Write itself.
	s.stateMu.Lock()
	s.lastAttempt = time.Now()
	s.stateMu.Unlock()
	if s.up.Swap(false) {
		metrics.DBUp.Set(0)
		s.log.Warn("sink: database write failed, routing rows to the buffer", "err", err)
	}
}

// toBuffer appends b to the SQLite buffer; on failure the rows go back into
// the memory queue.
func (s *Sink) toBuffer(parent context.Context, b model.Batch) {
	if b.Len() == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(parent), s.cfg.CloseTimeout)
	defer cancel()
	ev, err := s.buf.Append(ctx, b)
	if err != nil {
		s.bufOK.Store(false)
		s.log.Error("sink: buffer append failed, keeping rows in memory",
			"err", err, "samples", len(b.Samples), "aggregates", len(b.Aggregates),
			"counters", len(b.Counters), "events", len(b.Events))
		s.requeue(b)
	} else {
		s.bufOK.Store(true)
		s.addCounter(func(c *Stats) {
			c.Buffered += int64(b.Len())
			c.BufferedAggregates += int64(len(b.Aggregates))
		})
	}
	if ev.Total() > 0 {
		s.evicted(ev)
	}
}

// evicted logs a buffer eviction and enqueues a buffer_eviction event.
func (s *Sink) evicted(ev buffer.Evicted) {
	detail := map[string]any{
		"samples":    strconv.Itoa(ev.Samples),
		"aggregates": strconv.Itoa(ev.Aggregates),
		"counters":   strconv.Itoa(ev.Counters),
		"events":     strconv.Itoa(ev.Events),
	}
	if ev.Counters > 0 {
		s.log.Error("sink: buffer full, evicted counter rows", "samples", ev.Samples, "aggregates", ev.Aggregates,
			"counters", ev.Counters, "events", ev.Events)
	} else {
		s.log.Warn("sink: buffer full, evicted rows", "samples", ev.Samples, "aggregates", ev.Aggregates,
			"counters", ev.Counters, "events", ev.Events)
	}
	s.add(model.Batch{Events: []model.Event{model.NewEvent(model.EventBufferEviction, nil, detail)}}, 0, 0)
}

func (s *Sink) backfillLoop(ctx context.Context) {
	t := time.NewTicker(s.cfg.FlushInterval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		case <-s.bfWake:
		}
		s.backfill(ctx)
	}
}

// backfill replays the buffer oldest-first while the database is up. Rows are
// acknowledged only after the database committed them.
func (s *Sink) backfill(ctx context.Context) {
	for ctx.Err() == nil && s.DBUp() {
		b, last, err := s.buf.Peek(ctx, s.cfg.BackfillChunk)
		if err != nil {
			s.bufOK.Store(false)
			s.log.Error("sink: buffer peek failed", "err", err)
			return
		}
		s.bufOK.Store(true)
		if b.Len() == 0 || last == 0 {
			return
		}
		// Non-transient (poison) rows are dead-lettered and the chunk is still acked.
		if err := s.writeIsolated(ctx, b, storage.PathBackfill); err != nil {
			if ctx.Err() == nil {
				s.markDown(err)
			}
			return
		}
		s.addCounter(func(c *Stats) {
			c.WrittenBackfill += int64(b.Len())
			c.WrittenAggregates += int64(len(b.Aggregates))
		})
		// A failure (or crash) between the commit above and this Ack only
		// replays the chunk; the database ignores the duplicates.
		ackCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), s.cfg.CloseTimeout)
		err = s.buf.Ack(ackCtx, last)
		cancel()
		if err != nil {
			s.bufOK.Store(false)
			s.log.Error("sink: buffer ack failed, chunk will be replayed", "err", err)
			return
		}
		s.bufOK.Store(true)
	}
}

// Close stops the loops, then persists whatever is still queued: to the
// database when it is up (a reconnect is tried once), otherwise to the SQLite
// buffer, all within CloseTimeout. Rows that could not be persisted are logged
// and reported in the returned error. Rows already in the buffer stay there
// for the next start. Enqueue after Close drops (and logs) rows.
func (s *Sink) Close(ctx context.Context) error {
	deadline := time.Now().Add(s.cfg.CloseTimeout)
	cctx, cancel := context.WithDeadline(ctx, deadline)
	defer cancel()

	// Reserve a quarter of the budget (at least 250 ms) for the buffer fallback.
	reserve := max(s.cfg.CloseTimeout/4, 250*time.Millisecond)
	dbCtx, dbCancel := context.WithDeadline(cctx, deadline.Add(-reserve))
	defer dbCancel()

	// Stop the run loop gracefully: it finishes the write it already has in
	// flight (typically the service_stop event that was just enqueued and woke
	// it) before exiting. Cancelling that write instead would divert its rows
	// to the buffer although the database is up. A write that outlives the
	// database share of the budget is cancelled (its rows go to the buffer).
	s.quitOnce.Do(func() { close(s.quit) })
	s.runMu.Lock()
	stop, done := s.cancel, s.runDone
	s.runMu.Unlock()
	if stop != nil {
		select {
		case <-done:
		case <-dbCtx.Done():
			stop()
			select {
			case <-done:
			case <-cctx.Done():
				s.log.Error("sink: run loop did not stop within the close timeout")
			}
		}
	}
	s.flush(dbCtx, cctx, true)

	s.mu.Lock()
	s.closed = true
	left := s.queue
	s.mu.Unlock()
	// Rows that arrived between the flush and closing; they go to the buffer.
	if left.Len() > 0 {
		s.flushMu.Lock()
		left = s.take()
		s.toBuffer(cctx, left)
		s.flushMu.Unlock()
	}

	s.mu.Lock()
	rem := s.queue
	s.mu.Unlock()
	if rem.Len() > 0 {
		s.log.Error("sink: rows not persisted at close",
			"samples", len(rem.Samples), "aggregates", len(rem.Aggregates),
			"counters", len(rem.Counters), "events", len(rem.Events))
		return fmt.Errorf("sink: %w: %d samples, %d aggregates, %d counters, %d events",
			ErrNotPersisted, len(rem.Samples), len(rem.Aggregates), len(rem.Counters), len(rem.Events))
	}
	return nil
}

// ErrNotPersisted is wrapped by the error Close returns when rows were lost
// because neither the database nor the buffer accepted them.
var ErrNotPersisted = errors.New("rows not persisted")
