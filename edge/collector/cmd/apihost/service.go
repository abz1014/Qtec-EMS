package main

import (
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"sync"
	"time"

	"github.com/kardianos/service"
	"gopkg.in/natefinch/lumberjack.v2"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/winsvc"
)

// Service identity and recovery settings (same pattern as the collector).
const (
	serviceName        = "QtechEmsApi"
	serviceDisplayName = "Q-Tech EMS API"
	serviceDescription = "Q-Tech EMS web API and web app (Node.js), started and stopped by the apihost wrapper."
)

// serviceConfig returns the kardianos configuration. The service runs
// "apihost run <flags>", so every path is fixed at install time. It has no
// Dependencies: the API reports "database down" itself and recovers.
func serviceConfig(o options) *service.Config {
	args := []string{"run",
		"-node", o.node, "-app", o.app, "-env-file", o.envFile,
		"-log-file", o.logFile,
		"-log-max-mb", fmt.Sprint(o.logMaxMB), "-log-max-backups", fmt.Sprint(o.logMaxBackups),
		"-stop-wait", o.stopWait.String(), "-workdir", o.workDir,
	}
	if o.passwordFile != "" {
		args = append(args, "-password-file", o.passwordFile)
	}
	return &service.Config{
		Name:        serviceName,
		DisplayName: serviceDisplayName,
		Description: serviceDescription,
		Arguments:   args,
		Option: service.KeyValue{
			"StartType":              "automatic",
			"OnFailure":              "restart",
			"OnFailureDelayDuration": "10s",
			"OnFailureResetPeriod":   86400,
		},
	}
}

// program implements service.Interface around one child process.
type program struct {
	sp       *spec
	log      *slog.Logger
	out      io.Writer // the child's stdout and stderr
	stopWait time.Duration
	svcLog   service.Logger // Windows Event Log when running as a service; may be nil
	exit     func(int)

	mu       sync.Mutex
	cmd      *exec.Cmd
	stdin    io.WriteCloser
	done     chan struct{}
	stopping bool
}

func (p *program) Start(service.Service) error {
	cmd := exec.Command(p.sp.Node, p.sp.App)
	cmd.Dir = p.sp.WorkDir
	cmd.Env = p.sp.Env
	cmd.Stdout = p.out
	cmd.Stderr = p.out
	stdin, err := cmd.StdinPipe()
	if err != nil {
		p.logError("api failed to start", err)
		return err
	}
	if err := cmd.Start(); err != nil {
		p.logError("api failed to start", err)
		return err
	}
	done := make(chan struct{})
	p.mu.Lock()
	p.cmd, p.stdin, p.done = cmd, stdin, done
	p.mu.Unlock()
	p.log.Info("api started", "pid", cmd.Process.Pid, "version", version)
	p.sysInfo(fmt.Sprintf("%s started (pid %d)", serviceDisplayName, cmd.Process.Pid))
	go func() {
		defer close(done)
		err := cmd.Wait()
		code := -1
		if cmd.ProcessState != nil {
			code = cmd.ProcessState.ExitCode()
		}
		p.log.Info("api process ended", "pid", cmd.Process.Pid, "exit_code", code)
		p.mu.Lock()
		stopping := p.stopping
		p.mu.Unlock()
		if stopping {
			return
		}
		// Unexpected exit: fail this process too so the service manager restarts the service.
		p.logError("api exited unexpectedly", fmt.Errorf("%v", err))
		p.exit(1)
	}()
	return nil
}

// Stop closes the child's standard input (the API then closes itself) and waits
// up to stopWait; after that the child is killed.
func (p *program) Stop(service.Service) error {
	p.mu.Lock()
	cmd, stdin, done := p.cmd, p.stdin, p.done
	p.stopping = true
	p.mu.Unlock()
	if cmd == nil {
		return nil
	}
	_ = stdin.Close()
	select {
	case <-done:
		p.log.Info("api stopped")
		p.sysInfo(serviceDisplayName + " stopped")
	case <-time.After(p.stopWait):
		p.log.Error("api did not stop within the grace period; killing it", "wait", p.stopWait.String())
		p.sysInfo(serviceDisplayName + " stop timed out; killed")
		_ = cmd.Process.Kill()
		<-done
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
func runServiceCommand(o options, stdout io.Writer) error {
	switch o.command {
	case "run":
		return runAPI(o)
	case "install":
		// Refuse to install a service that could never start.
		if _, err := loadSpec(o); err != nil {
			return fmt.Errorf("check failed (service not installed): %w", err)
		}
	}
	svc, err := service.New(&program{}, serviceConfig(o))
	if err != nil {
		return err
	}
	if o.command == "status" {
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
	if err := service.Control(svc, o.command); err != nil {
		return err
	}
	_, _ = fmt.Fprintf(stdout, "%s: %s ok\n", serviceName, o.command)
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

// newLogWriter is the rotating log file; the host's own lines and the API's
// output go to the same file.
func newLogWriter(o options) *lumberjack.Logger {
	return &lumberjack.Logger{Filename: o.logFile, MaxSize: o.logMaxMB, MaxBackups: o.logMaxBackups}
}

// runAPI blocks until the service is stopped (SCM: stop, shutdown or
// pre-shutdown) or Ctrl+C is pressed (interactive).
func runAPI(o options) error {
	sp, err := loadSpec(o)
	if err != nil {
		return err
	}
	lj := newLogWriter(o)
	defer func() { _ = lj.Close() }()
	var w io.Writer = lj
	if service.Interactive() {
		w = io.MultiWriter(lj, os.Stdout)
	}
	log := slog.New(slog.NewJSONHandler(w, nil)).With("component", "apihost")
	prg := &program{sp: sp, log: log, out: w, stopWait: o.stopWait, exit: os.Exit}
	svc, err := service.New(prg, serviceConfig(o))
	if err != nil {
		return err
	}
	if !service.Interactive() {
		if sl, err := svc.Logger(nil); err == nil {
			prg.svcLog = sl
		}
	}
	if err := winsvc.Run(svc, serviceName, prg, o.stopWait); err != nil {
		log.Error("service run failed", "err", err)
		return err
	}
	return nil
}
