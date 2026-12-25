// Package app wires the collector together: registry, drivers, pollers, sink,
// store, buffer, sampler, clock watch and the health server.
package app

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"path/filepath"
	"sync"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/agg"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/buffer"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/clockwatch"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/health"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/live"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/metrics"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/poller"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/sampler"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/sink"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
	_ "github.com/abz1014/Qtec-EMS/edge/collector/internal/storage/backends" // register the database backends
)

// Timing of the startup and shutdown steps.
const (
	seedTimeout     = 3 * time.Second
	sinkCloseCtx    = 5 * time.Second
	sinkCloseBudget = 4 * time.Second // sink.Config.CloseTimeout
	healthShutdown  = time.Second
	workerStopWait  = 2 * time.Second
)

// Options tunes New.
type Options struct {
	// Logger receives all application logs (default: discard).
	Logger *slog.Logger
	// SkipHealth disables the health server (tests).
	SkipHealth bool
	// HealthListen overrides cfg.Health.Listen when non-empty (it must still be loopback).
	HealthListen string
	// Version is recorded in the service_start event (default "dev").
	Version string
	// AggInterval is the aggregation bucket length (default one minute; it must
	// be a multiple of one minute because aggregate rows are minute-aligned).
	AggInterval time.Duration
}

// App is the assembled collector. Create it with New and call Run once.
type App struct {
	cfg  *config.Config
	opts Options
	log  *slog.Logger

	reg      *registry.Registry
	cache    *live.Cache
	counters *quality.CounterTracker
	buf      *buffer.Buffer
	st       storage.Backend // nil when the database password is unavailable
	sink     *sink.Sink
	workers  []*poller.Worker
	sampler  *sampler.Sampler
	agg      *agg.Aggregator
	clock    *clockwatch.Watcher
	health   *health.Server

	// watchdogHold overrides DefaultWatchdogHold (tests).
	watchdogHold time.Duration
	// watchdogExit, when set, replaces the default exit (cancel Run with ErrWatchdog) (tests).
	watchdogExit func(error)
}

// noDB is the sink's Store when the database cannot even be configured
// (missing password): every call fails, so everything goes to the buffer.
type noDB struct{ err error }

func (n noDB) Ping(context.Context) error                   { return n.err }
func (n noDB) Sync(context.Context, storage.SyncSpec) error { return n.err }
func (n noDB) Write(context.Context, model.Batch, storage.Path) (storage.WriteResult, error) {
	return storage.WriteResult{}, n.err
}

// Classify treats every noDB error as transient, as an unknown error is.
func (n noDB) Classify(error) (bool, string) { return true, "" }

// New builds every component. It does not touch the network: the database is
// dialled lazily and the readers connect on first use.
func New(cfg *config.Config, opts Options) (*App, error) {
	if cfg == nil {
		return nil, errors.New("app: nil config")
	}
	log := opts.Logger
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	if opts.Version == "" {
		opts.Version = "dev"
	}
	a := &App{cfg: cfg, opts: opts, log: log}

	reg, err := registry.Build(cfg)
	if err != nil {
		return nil, fmt.Errorf("app: %w", err)
	}
	a.reg = reg
	a.cache = live.New(cfg.Polling.StaleFactor)
	a.counters = quality.NewCounterTracker()

	buf, err := buffer.Open(cfg.Buffer.Path, int64(cfg.Buffer.MaxSizeMB)<<20)
	if err != nil {
		return nil, fmt.Errorf("app: %w", err)
	}
	a.buf = buf
	ok := false
	defer func() {
		if !ok {
			a.closeResources()
		}
	}()

	factors := counterFactors(reg)
	converted, dropped, cerr := buf.ConvertCounters(context.Background(), factors)
	switch {
	case cerr != nil:
		log.Error("buffered counter rows could not be converted; they stay in the buffer until a later start", "err", cerr)
	case converted+dropped > 0:
		log.Info("converted buffered counter rows to whole Wh", "rows", converted)
		if dropped > 0 {
			log.Warn("dropped buffered counter rows that could not be rescaled after a scale change", "rows", dropped)
		}
	}
	// Until the database says which saved units match, no converted counter is
	// published: its number could be read under the old unit.
	unconfirmed := map[quality.Key]bool{}
	one := big.NewRat(1, 1)
	for k, m := range factors {
		if m.Cmp(one) != 0 {
			unconfirmed[k] = true
		}
	}
	a.cache.SetWithheld(unconfirmed)

	var sinkStore sink.Store
	password, perr := cfg.Database.Password()
	if perr != nil {
		log.Warn("database password unavailable; running buffer-only", "err", perr)
		sinkStore = noDB{err: perr}
	} else {
		st, err := storage.Open(context.Background(), cfg.Database, password)
		if err != nil {
			return nil, fmt.Errorf("app: %w", err)
		}
		if l, ok := st.(interface{ SetLogger(*slog.Logger) }); ok {
			l.SetLogger(log)
		}
		a.st = st
		sinkStore = st
	}

	a.sink = sink.New(sinkStore, buf, sink.Config{
		BatchSize:      cfg.Database.BatchSize,
		FlushInterval:  cfg.Database.FlushInterval,
		RetryInterval:  cfg.Database.RetryInterval,
		CloseTimeout:   sinkCloseBudget,
		DeadLetterPath: filepath.Join(filepath.Dir(cfg.Buffer.Path), "deadletter.jsonl"),
	}, storage.SpecFromRegistry(cfg, reg), log)

	for _, conn := range reg.Connections {
		cc := conn.Config
		rd, err := driver.New(driverOptions(cc))
		if err != nil {
			return nil, fmt.Errorf("app: connection %q: %w", cc.ID, err)
		}
		a.workers = append(a.workers, poller.NewWorker(conn, rd, a.cache, a.counters, a.sink, poller.WorkerConfig{
			Fast: cfg.Polling.Fast, Slow: cfg.Polling.Slow, Retries: cc.Retries,
			InterRequestDelay: cc.InterRequestDelay, Timeout: cc.Timeout,
			OfflineProbeInterval: cc.OfflineProbeInterval,
		}, log))
	}

	a.sampler = sampler.New(a.cache, counterKeys(reg), cfg.Polling.SampleInterval, a.sink, log)
	a.agg = agg.New(counterKeys(reg), opts.AggInterval, cfg.Polling.Fast, a.sink, nil, log)
	a.cache.SetObserver(a.agg.Observer())
	a.clock = clockwatch.New(a.sink, log, clockwatch.Options{})

	if !opts.SkipHealth {
		listen := cfg.Health.Listen
		if opts.HealthListen != "" {
			listen = opts.HealthListen
		}
		h, err := health.New(listen, a.cache, statusSource{a}, metrics.Registry())
		if err != nil {
			return nil, fmt.Errorf("app: %w", err)
		}
		a.health = h
	}
	ok = true
	return a, nil
}

// counterKeys returns the set of counter tags of all configured devices.
func counterKeys(reg *registry.Registry) map[quality.Key]bool {
	out := map[quality.Key]bool{}
	for _, d := range reg.AllDevices() {
		for _, b := range d.Blocks {
			for _, t := range b.Tags {
				if t.Counter {
					out[quality.Key{Device: d.ID, Tag: t.Key}] = true
				}
			}
		}
	}
	return out
}

// counterFactors returns, for every counter tag, the factor from the raw
// register value to the stored one.
func counterFactors(reg *registry.Registry) map[quality.Key]*big.Rat {
	out := map[quality.Key]*big.Rat{}
	for _, d := range reg.AllDevices() {
		for _, b := range d.Blocks {
			for _, t := range b.Tags {
				if t.Spec.Counter != nil {
					out[quality.Key{Device: d.ID, Tag: t.Key}] = t.Spec.Counter
				}
			}
		}
	}
	return out
}

type statusSource struct{ a *App }

func (s statusSource) SchedulerAlive() bool { return poller.Alive(2 * s.a.cfg.Polling.Fast) }
func (s statusSource) DBUp() bool           { return s.a.sink.DBUp() }
func (s statusSource) BufferWritable() bool { return s.a.sink.BufferWritable() }

// Live returns the live cache.
func (a *App) Live() *live.Cache { return a.cache }

// Sink returns the write path.
func (a *App) Sink() *sink.Sink { return a.sink }

// HealthAddr returns the bound health address ("" when health is disabled).
func (a *App) HealthAddr() string {
	if a.health == nil {
		return ""
	}
	return a.health.Addr()
}

func (a *App) closeResources() {
	if a.buf != nil {
		_ = a.buf.Close()
	}
	if a.st != nil {
		a.st.Close()
	}
}

// Run starts everything and blocks until ctx is done, then shuts down in
// order. It returns within about 6 s of cancellation.
func (a *App) Run(ctx context.Context) error {
	if a.st != nil {
		a.seedCounters(ctx)
	}

	var runErr error
	if a.health != nil {
		if err := a.health.Start(); err != nil {
			a.closeResources()
			return fmt.Errorf("app: %w", err)
		}
	}

	a.sink.Enqueue(model.Batch{Events: []model.Event{
		model.NewEvent(model.EventServiceStart, nil, map[string]any{
			"version": a.opts.Version, "config": a.cfg.Path, "devices": len(a.reg.AllDevices()),
		}),
	}})

	sinkCtx, stopSink := context.WithCancel(context.Background())
	defer stopSink()
	var sinkWG sync.WaitGroup
	sinkWG.Add(1)
	go func() { defer sinkWG.Done(); a.sink.Run(sinkCtx) }()

	ctx, cancelCause := context.WithCancelCause(ctx)
	defer cancelCause(nil)
	runCtx, stop := context.WithCancel(ctx)
	defer stop()
	var wg sync.WaitGroup
	a.startWatchdog(&wg, runCtx, cancelCause)
	for _, w := range a.workers {
		wg.Go(func() { _ = w.Run(runCtx) })
	}
	wg.Go(func() { a.sampler.Run(runCtx) })
	wg.Go(func() { a.agg.Run(runCtx) })
	wg.Go(func() { a.clock.Run(runCtx) })
	if c, ok := a.st.(changedCounters); ok {
		wg.Go(func() { a.runWithheld(runCtx, c, a.cfg.Polling.Fast) })
	}
	if b, ok := a.st.(beater); ok {
		wg.Go(func() { a.runHeartbeat(runCtx, b, heartbeatEvery) })
	}
	a.log.Info("collector running", "devices", len(a.reg.AllDevices()),
		"connections", len(a.reg.Connections), "health", a.HealthAddr())

	<-ctx.Done()
	a.log.Info("collector stopping")
	stop()
	waited := make(chan struct{})
	go func() { wg.Wait(); close(waited) }()
	select {
	case <-waited:
	case <-time.After(workerStopWait):
		a.log.Error("workers did not stop in time")
	}

	// The workers have stopped: flush the partial bucket to the sink before
	// service_stop, so no observation is lost.
	if n := a.agg.Close(); n > 0 {
		a.log.Info("flushed partial aggregate bucket", "rows", n)
	}
	a.sink.Enqueue(model.Batch{Events: []model.Event{
		model.NewEvent(model.EventServiceStop, nil, map[string]any{"version": a.opts.Version}),
	}})
	cctx, cancel := context.WithTimeout(context.Background(), sinkCloseCtx)
	if err := a.sink.Close(cctx); err != nil {
		a.log.Error("sink close", "err", err)
		runErr = err
	}
	cancel()
	stopSink()
	sinkWG.Wait()

	if err := a.buf.Close(); err != nil {
		a.log.Error("buffer close", "err", err)
	}
	if a.st != nil {
		a.st.Close()
	}
	if a.health != nil {
		hctx, hcancel := context.WithTimeout(context.Background(), healthShutdown)
		if err := a.health.Shutdown(hctx); err != nil {
			a.log.Warn("health shutdown", "err", err)
		}
		hcancel()
	}
	if errors.Is(context.Cause(ctx), ErrWatchdog) {
		return errors.Join(ErrWatchdog, runErr)
	}
	return runErr
}

// changedCounters is implemented by backends that can tell which counters are
// saved in another unit or factor than the configuration reads them in.
type changedCounters interface {
	ChangedCounters(ctx context.Context, spec storage.SyncSpec) (map[quality.Key]bool, error)
}

// runWithheld keeps the live cache's withheld set in step with the database, so
// that a counter comes back by itself when the unit correction releases it. A
// failed query keeps the last answer.
func (a *App) runWithheld(ctx context.Context, c changedCounters, every time.Duration) {
	spec := storage.SpecFromRegistry(a.cfg, a.reg)
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		qctx, cancel := context.WithTimeout(ctx, seedTimeout)
		changed, err := c.ChangedCounters(qctx, spec)
		cancel()
		if err == nil {
			a.cache.SetWithheld(changed)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// seedCounters loads the last good counter values from the database so the
// first reading after a restart is compared against them.
func (a *App) seedCounters(ctx context.Context) {
	sctx, cancel := context.WithTimeout(ctx, seedTimeout)
	defer cancel()
	m, err := a.st.LatestCounters(sctx)
	if err != nil {
		a.log.Warn("counter baselines unavailable; first reading becomes the baseline", "err", err)
		return
	}
	// A value saved in another unit or factor must not be compared with a new
	// reading: it would look like a counter reset at every start while held.
	if c, ok := a.st.(changedCounters); ok {
		changed, err := c.ChangedCounters(sctx, storage.SpecFromRegistry(a.cfg, a.reg))
		if err != nil {
			a.log.Warn("counter baselines unavailable; first reading becomes the baseline", "err", err)
			return
		}
		a.cache.SetWithheld(changed)
		for k := range changed {
			delete(m, k)
		}
	}
	a.counters.Seed(m)
	a.log.Info("counter baselines seeded", "counters", len(m))
}

// driverOptions maps a validated connection config to driver options,
// including the serial settings of modbus_rtu connections.
func driverOptions(cc config.Connection) driver.Options {
	return driver.Options{
		Type:       cc.Type,
		Host:       cc.Host,
		Port:       cc.Port,
		Timeout:    cc.Timeout,
		SerialPort: cc.SerialPort,
		Baud:       cc.Baud,
		DataBits:   cc.DataBits,
		Parity:     cc.Parity,
		StopBits:   cc.StopBits,
	}
}
