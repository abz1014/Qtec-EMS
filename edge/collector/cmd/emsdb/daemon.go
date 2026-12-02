package main

import (
	"context"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/connect"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/health"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/metrics"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/redact"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/jobs"
)

// daemon is the long-running part of "emsdb run". In this skeleton it owns
// the two connections, the health tracker and server, and checks that both
// databases answer. The replication cycle (H4, H5) and the job scheduler (H6)
// plug into Run later.
type daemon struct {
	cfg     *config.Config
	log     *slog.Logger
	secrets *redact.Set
	src     *connect.PG
	dst     *connect.MSSQL
	tracker *health.Tracker
	srv     *health.Server
	sched   *jobs.Scheduler
	lastUp  map[string]bool // touched only by the Run goroutine
}

// newDaemon reads the secret files, registers them for redaction and builds
// the connections (which do not dial yet) and the health server.
func newDaemon(cfg *config.Config, log *slog.Logger, secrets *redact.Set) (*daemon, error) {
	srcPw, err := cfg.Source.Password()
	if err != nil {
		return nil, err
	}
	secrets.Add(srcPw)
	dstPw, err := cfg.Target.Password()
	if err != nil {
		return nil, err
	}
	secrets.Add(dstPw)

	ctx := context.Background()
	src, err := connect.OpenPG(ctx, cfg.Source, srcPw)
	if err != nil {
		return nil, secrets.Err(err)
	}
	dst, err := connect.OpenMSSQL(cfg.Target, dstPw)
	if err != nil {
		src.Close()
		return nil, secrets.Err(err)
	}
	tracker := health.NewTracker(health.Options{
		Streams:          streamsToTrack(cfg),
		MaxLag:           cfg.Health.MaxLag,
		ReconcileEnabled: cfg.Reconcile.Enabled && len(streamsToTrack(cfg)) > 0,
		ReconcileMaxAge:  cfg.Health.ReconcileMaxAge,
		StartupGrace:     cfg.Health.StartupGrace,
	})
	srv, err := health.NewServer(cfg.Health.Listen, tracker, metrics.Registry())
	if err != nil {
		src.Close()
		_ = dst.Close()
		return nil, err
	}
	sched, err := newScheduler(cfg, dst.DB(), log, secrets.Err)
	if err != nil {
		src.Close()
		_ = dst.Close()
		_ = srv.Shutdown(context.Background())
		return nil, err
	}
	return &daemon{lastUp: map[string]bool{}, cfg: cfg, log: log, secrets: secrets, src: src, dst: dst, tracker: tracker, srv: srv, sched: sched}, nil
}

// streamsToTrack is the set of streams that count towards /healthz. Until the
// stream implementations exist (H4, H5) no stream is registered, so none is
// tracked and the endpoint reports only connectivity.
func streamsToTrack(*config.Config) []string { return nil }

// Run serves health and metrics and checks both databases until ctx ends.
func (d *daemon) Run(ctx context.Context) error {
	metrics.BuildInfo.WithLabelValues(version).Set(1)
	if err := d.srv.Start(); err != nil {
		return err
	}
	d.log.Info("emsdb running",
		"health", d.srv.Addr(), "source", d.src.String(), "target", d.dst.String(),
		"note", "replication streams are not implemented yet (tasks H4, H5)")

	defer func() {
		sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := d.srv.Shutdown(sctx); err != nil {
			d.log.Warn("health shutdown", "err", err)
		}
		d.src.Close()
		if err := d.dst.Close(); err != nil {
			d.log.Warn("target close", "err", d.secrets.Err(err))
		}
	}()

	var jobsDone sync.WaitGroup
	jobsDone.Add(1)
	go func() {
		defer jobsDone.Done()
		d.log.Info("job scheduler started", "jobs", d.sched.Names(), "zone", jobs.KarachiZone)
		_ = d.sched.Run(ctx)
	}()
	// Registered after the close defer, so it runs first: no job may use the connection while it closes.
	defer jobsDone.Wait()

	d.check(ctx)
	t := time.NewTicker(d.cfg.Sync.Interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-t.C:
			d.check(ctx)
		}
	}
}

// check pings both databases and records the result. Errors are logged only
// when the state changes, so an outage does not flood the log.
func (d *daemon) check(ctx context.Context) {
	pctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	d.report("source", d.src.Ping(pctx), d.tracker.SetSourceUp)
	d.report("target", d.dst.Ping(pctx), d.tracker.SetTargetUp)
}

func (d *daemon) report(which string, err error, set func(bool)) {
	up := err == nil
	set(up)
	if prev, seen := d.lastUp[which]; seen && prev == up {
		return
	}
	d.lastUp[which] = up
	if up {
		d.log.Info(fmt.Sprintf("%s database reachable", which))
		return
	}
	d.log.Warn(fmt.Sprintf("%s database not reachable", which), "err", d.secrets.Err(err))
}
