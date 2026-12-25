package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"sync"
	"time"

	"github.com/kardianos/service"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/app"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/winsvc"
)

// Service identity and recovery settings.
const (
	serviceName        = "QtechEmsCollector"
	serviceDisplayName = "Q-Tech EMS Collector"
	serviceDescription = "Polls Modbus energy meters read-only and stores readings in PostgreSQL/TimescaleDB, buffering locally during outages."

	stopWait = 8 * time.Second
)

// serviceConfig returns the kardianos configuration. The service runs
// "collector run -config <abs>", so the config path is fixed at install time.
// It deliberately has no Dependencies: the collector must run (buffer-only)
// without PostgreSQL.
func serviceConfig(configPath string) *service.Config {
	return &service.Config{
		Name:        serviceName,
		DisplayName: serviceDisplayName,
		Description: serviceDescription,
		Arguments:   []string{"run", "-config", configPath},
		// Keys/values as read by kardianos/service v1.3.0 service_windows.go (the
		// constants exist only in the windows build, so literals are used here;
		// other platforms ignore them).
		Option: service.KeyValue{
			"StartType":              "automatic",
			"OnFailure":              "restart",
			"OnFailureDelayDuration": "10s",
			"OnFailureResetPeriod":   86400,
		},
	}
}

// program implements service.Interface.
type program struct {
	cfg     *config.Config
	log     *slog.Logger
	svcLog  service.Logger // Windows Event Log when running as a service; may be nil
	newApp  func() (runner, error)
	exit    func(int)
	version string

	mu     sync.Mutex
	cancel context.CancelFunc
	done   chan struct{}
}

// runner is the part of *app.App the program uses.
type runner interface {
	Run(ctx context.Context) error
}

func newProgram(cfg *config.Config, log *slog.Logger) *program {
	p := &program{cfg: cfg, log: log, exit: os.Exit, version: version}
	p.newApp = func() (runner, error) {
		return app.New(cfg, app.Options{Logger: log, Version: p.version})
	}
	return p
}

// Start builds the app and runs it in a goroutine; it must not block.
func (p *program) Start(service.Service) error {
	a, err := p.newApp()
	if err != nil {
		p.logError("collector failed to start", err)
		return err
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	p.mu.Lock()
	p.cancel, p.done = cancel, done
	p.mu.Unlock()

	p.log.Info("collector starting", "version", p.version, "config", p.cfg)
	p.sysInfo(fmt.Sprintf("%s starting (version %s, config %s)", serviceDisplayName, p.version, p.cfg.Path))
	go func() {
		defer close(done)
		err := a.Run(ctx)
		if err != nil && ctx.Err() == nil {
			// Unexpected exit: fail the process so SCM recovery restarts it.
			p.logError("collector stopped unexpectedly", err)
			p.exit(1)
		}
	}()
	return nil
}

// Stop cancels the app and waits up to stopWait for it to finish.
func (p *program) Stop(service.Service) error {
	p.mu.Lock()
	cancel, done := p.cancel, p.done
	p.mu.Unlock()
	if cancel == nil {
		return nil
	}
	cancel()
	select {
	case <-done:
		p.log.Info("collector stopped")
		p.sysInfo(serviceDisplayName + " stopped")
	case <-time.After(stopWait):
		p.log.Error("collector did not stop within the grace period", "wait", stopWait.String())
		p.sysInfo(serviceDisplayName + " stop timed out")
	}
	return nil
}

func (p *program) logError(msg string, err error) {
	p.log.Error(msg, "err", err)
	if p.svcLog != nil {
		_ = p.svcLog.Errorf("%s: %v", msg, err)
	}
}

func (p *program) sysInfo(msg string) {
	if p.svcLog != nil {
		_ = p.svcLog.Info(msg)
	}
}

// runServiceCommand handles run/install/uninstall/start/stop/status.
func runServiceCommand(opts options, stdout io.Writer) error {
	switch opts.command {
	case "run":
		return runCollector(opts.configPath)
	case "install":
		// Refuse to install a service that could never start.
		if _, err := config.Load(opts.configPath); err != nil {
			return fmt.Errorf("config check failed (service not installed): %w", err)
		}
	}
	svc, err := service.New(&program{}, serviceConfig(opts.configPath))
	if err != nil {
		return err
	}
	if opts.command == "status" {
		st, err := svc.Status()
		if err != nil {
			if errors.Is(err, service.ErrNotInstalled) {
				_, _ = fmt.Fprintf(stdout, "%s: not installed\n", serviceName)
				return nil
			}
			return err
		}
		_, _ = fmt.Fprintf(stdout, "%s: %s\n", serviceName, statusText(st))
		return nil
	}
	if err := service.Control(svc, opts.command); err != nil {
		return err
	}
	if opts.command == "install" {
		if dir := certsDir(); dir != "" {
			if err := ensureCertsDir(dir, true); err != nil {
				_, _ = fmt.Fprintf(stdout, "WARNING: certificates folder %s: %v\n", dir, err)
			}
		}
	}
	_, _ = fmt.Fprintf(stdout, "%s: %s ok\n", serviceName, opts.command)
	return nil
}

func statusText(s service.Status) string {
	switch s {
	case service.StatusRunning:
		return "running"
	case service.StatusStopped:
		return "stopped"
	default:
		return "unknown"
	}
}

// runCollector loads the config, sets up logging and blocks until the service
// is stopped (SCM: stop, shutdown or pre-shutdown) or Ctrl+C is pressed
// (interactive).
func runCollector(configPath string) error {
	cfg, err := config.Load(configPath)
	if err != nil {
		return err
	}
	interactive := service.Interactive()
	log, closer := newLogger(cfg, interactive)
	defer func() { _ = closer.Close() }()
	for _, w := range cfg.Warnings {
		log.Warn("config warning", "warning", w)
	}
	// an upgraded site never runs "install" again: the service makes the folder
	if dir := certsDir(); dir != "" && !interactive {
		if err := ensureCertsDir(dir, false); err != nil {
			log.Warn("certificates folder", "dir", dir, "err", err)
		}
	}
	// host name lookups run on the side: they must never hold up the start
	go func() {
		shared, notes := cfg.CheckSharedAddresses(context.Background(), nil, config.AddressLookupTimeout)
		for _, w := range shared {
			log.Warn("config warning", "warning", w)
		}
		for _, n := range notes {
			log.Info("config note", "note", n)
		}
	}()

	prg := newProgram(cfg, log)
	svc, err := service.New(prg, serviceConfig(configPath))
	if err != nil {
		return err
	}
	if !interactive {
		if sl, err := svc.Logger(nil); err == nil {
			prg.svcLog = sl
		}
	}
	if err := winsvc.Run(svc, serviceName, prg, stopWait); err != nil {
		log.Error("service run failed", "err", err)
		return err
	}
	return nil
}
