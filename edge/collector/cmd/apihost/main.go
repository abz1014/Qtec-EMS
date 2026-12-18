// Command apihost runs the Q-Tech EMS API (Node.js) as a Windows service.
//
// The API is a Node program, which cannot talk to the Windows service manager
// by itself. apihost is the small service wrapper: it starts "node main.js"
// as a child process, writes the child's output to a rotating log file, and on
// stop closes the child's standard input so the API shuts down by itself (the
// alarm engine needs time to finish a catch-up). It reuses the service and log
// rotation libraries the collector already uses: no new dependency.
//
// Usage:
//
//	apihost <run|install|uninstall|start|stop|status|validate|version> [flags]
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"time"
)

// version is injected at build time with -ldflags "-X main.version=...".
var version = "dev"

const usageText = `Usage: apihost <command> [flags]

Commands:
  run        run in the foreground (or as the Windows service when started by SCM)
  install    install the Windows service "QtechEmsApi" (admin required)
  uninstall  remove the service (admin required)
  start      start the installed service
  stop       stop the installed service
  status     print the service status
  validate   check the settings and print the plan (0 = valid, 1 = errors)
  version    print version, Go version and platform

Flags (run, install, validate):
  -node path            node.exe (required)
  -app path             the API entry file, apps\api\dist\main.js (required)
  -env-file path        KEY=VALUE settings of the API, no password (required)
  -password-file path   one-line file with the database password; added to
                        DATABASE_URL in memory only (never written anywhere)
  -log-file path        rotating log file for the API output (required)
  -log-max-mb n         rotate at this size (default 50, same as the collector)
  -log-max-backups n    old log files kept (default 5, same as the collector)
  -stop-wait duration   how long to wait for the API to stop (default 40s, at least 35s)
  -workdir path         working folder of the API (default: parent of the folder of -app)
`

var commands = map[string]bool{
	"run": true, "install": true, "uninstall": true, "start": true,
	"stop": true, "status": true, "validate": true, "version": true,
}

// Defaults match the collector's logging defaults and the API's stop need.
const (
	defaultLogMaxMB      = 50
	defaultLogMaxBackups = 5
	defaultStopWait      = 40 * time.Second
	minStopWait          = 35 * time.Second
)

// options is the parsed command line. All paths are absolute.
type options struct {
	command       string
	node          string
	app           string
	envFile       string
	passwordFile  string
	logFile       string
	logMaxMB      int
	logMaxBackups int
	stopWait      time.Duration
	workDir       string
}

func parseArgs(args []string) (options, error) {
	if len(args) == 0 {
		return options{}, errors.New("missing command")
	}
	cmd := args[0]
	if cmd == "-h" || cmd == "-help" || cmd == "--help" || cmd == "help" {
		return options{}, flag.ErrHelp
	}
	if !commands[cmd] {
		return options{}, fmt.Errorf("unknown command %q", cmd)
	}
	o := options{command: cmd}
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	fs.StringVar(&o.node, "node", "", "")
	fs.StringVar(&o.app, "app", "", "")
	fs.StringVar(&o.envFile, "env-file", "", "")
	fs.StringVar(&o.passwordFile, "password-file", "", "")
	fs.StringVar(&o.logFile, "log-file", "", "")
	fs.IntVar(&o.logMaxMB, "log-max-mb", defaultLogMaxMB, "")
	fs.IntVar(&o.logMaxBackups, "log-max-backups", defaultLogMaxBackups, "")
	fs.DurationVar(&o.stopWait, "stop-wait", defaultStopWait, "")
	fs.StringVar(&o.workDir, "workdir", "", "")
	if err := fs.Parse(args[1:]); err != nil {
		return options{}, err
	}
	if fs.NArg() > 0 {
		return options{}, fmt.Errorf("unexpected argument %q", fs.Arg(0))
	}
	switch cmd {
	case "uninstall", "start", "stop", "status", "version":
		return o, nil
	}
	for _, r := range []struct {
		name string
		val  string
	}{{"-node", o.node}, {"-app", o.app}, {"-env-file", o.envFile}, {"-log-file", o.logFile}} {
		if r.val == "" {
			return options{}, fmt.Errorf("%s is required", r.name)
		}
	}
	for _, p := range []*string{&o.node, &o.app, &o.envFile, &o.passwordFile, &o.logFile, &o.workDir} {
		if *p == "" {
			continue
		}
		abs, err := filepath.Abs(*p)
		if err != nil {
			return options{}, fmt.Errorf("resolve path %q: %w", *p, err)
		}
		*p = abs
	}
	if o.workDir == "" {
		o.workDir = filepath.Dir(filepath.Dir(o.app))
	}
	if o.stopWait < minStopWait {
		return options{}, fmt.Errorf("-stop-wait %s is too short: the API needs at least %s to stop cleanly", o.stopWait, minStopWait)
	}
	if o.logMaxMB < 1 || o.logMaxBackups < 0 {
		return options{}, errors.New("-log-max-mb must be >= 1 and -log-max-backups >= 0")
	}
	return o, nil
}

func versionText() string {
	return fmt.Sprintf("apihost %s (%s, %s/%s)\n", version, runtime.Version(), runtime.GOOS, runtime.GOARCH)
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	opts, err := parseArgs(args)
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			_, _ = io.WriteString(stdout, usageText)
			return 0
		}
		_, _ = fmt.Fprintf(stderr, "apihost: %v\n\n%s", err, usageText)
		return 2
	}
	switch opts.command {
	case "version":
		_, _ = io.WriteString(stdout, versionText())
		return 0
	case "validate":
		sp, err := loadSpec(opts)
		if err != nil {
			_, _ = fmt.Fprintf(stderr, "INVALID: %v\n", err)
			return 1
		}
		_, _ = fmt.Fprint(stdout, sp.describe(opts))
		return 0
	default:
		if err := runServiceCommand(opts, stdout); err != nil {
			_, _ = fmt.Fprintf(stderr, "apihost %s: %v\n", opts.command, err)
			return 1
		}
		return 0
	}
}
