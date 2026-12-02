package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/kardianos/service"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/redact"
)

// Service identity and recovery settings.
const (
	serviceName        = "QtecEMS-DB"
	serviceDisplayName = "Q-Tech EMS DB Sync"
	serviceDescription = "Replicates the edge PostgreSQL/TimescaleDB history into SQL Server for reporting (read-only on PostgreSQL)."

	stopWait = 15 * time.Second
)

// virtualAccount is the Windows virtual service account of the service
// (plan 5.1): it needs no stored password, so SQL Server can map it with
// integrated security.
const virtualAccount = `NT SERVICE\QtecEMS-DB`

// defaultServiceAccount is the default of the install -service-account flag.
var defaultServiceAccount = func() string {
	if runtime.GOOS == "windows" {
		return virtualAccount
	}
	return ""
}()

// serviceConfig returns the kardianos configuration. The service runs
// "emsdb run -config <abs>", so the config path is fixed at install time.
// account "" or "system" keeps LocalSystem. There is deliberately no
// Dependencies entry: emsdb must start (and report unhealthy) while either
// database is down.
func serviceConfig(configPath, account string) *service.Config {
	c := &service.Config{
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
	if account != "" && !strings.EqualFold(account, "system") {
		c.UserName = account
	}
	return c
}

// runner is what the program runs in its goroutine.
type runner interface {
	Run(ctx context.Context) error
}

// program implements service.Interface.
type program struct {
	log    *slog.Logger
	svcLog service.Logger // Windows Event Log when running as a service; may be nil
	newRun func() (runner, error)
	exit   func(int)

	mu     sync.Mutex
	cancel context.CancelFunc
	done   chan struct{}
}

// Start builds the daemon and runs it in a goroutine; it must not block.
func (p *program) Start(service.Service) error {
	r, err := p.newRun()
	if err != nil {
		p.logError("emsdb failed to start", err)
		return err
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	p.mu.Lock()
	p.cancel, p.done = cancel, done
	p.mu.Unlock()

	p.log.Info("emsdb starting", "version", version)
	p.sysInfo(fmt.Sprintf("%s starting (version %s)", serviceDisplayName, version))
	go func() {
		defer close(done)
		err := r.Run(ctx)
		if err != nil && ctx.Err() == nil {
			// Unexpected exit: fail the process so SCM recovery restarts it.
			p.logError("emsdb stopped unexpectedly", err)
			p.exit(1)
		}
	}()
	return nil
}

// Stop cancels the daemon and waits up to stopWait for it to finish.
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
		p.log.Info("emsdb stopped")
		p.sysInfo(serviceDisplayName + " stopped")
	case <-time.After(stopWait):
		p.log.Error("emsdb did not stop within the grace period", "wait", stopWait.String())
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
		return runDaemon(opts.configPath)
	case "install":
		// Refuse to install a service that could never start.
		if _, err := config.Load(opts.configPath); err != nil {
			return fmt.Errorf("config check failed (service not installed): %w", err)
		}
	}
	svc, err := service.New(&program{}, serviceConfig(opts.configPath, opts.serviceAccount))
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

// runDaemon loads the config, sets up logging and blocks in svc.Run until the
// service is stopped (SCM) or Ctrl+C is pressed (interactive).
func runDaemon(configPath string) error {
	cfg, err := config.Load(configPath)
	if err != nil {
		return err
	}
	interactive := service.Interactive()
	secrets := &redact.Set{}
	log, closer := newLogger(cfg, interactive, secrets)
	defer func() { _ = closer.Close() }()

	prg := &program{log: log, exit: os.Exit}
	prg.newRun = func() (runner, error) { return newDaemon(cfg, log, secrets) }
	svc, err := service.New(prg, serviceConfig(configPath, ""))
	if err != nil {
		return err
	}
	if !interactive {
		if sl, err := svc.Logger(nil); err == nil {
			prg.svcLog = sl
		}
	}
	if err := svc.Run(); err != nil {
		log.Error("service run failed", "err", err)
		return err
	}
	return nil
}
