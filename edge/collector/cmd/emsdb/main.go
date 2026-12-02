// Command emsdb replicates the edge PostgreSQL/TimescaleDB history into a
// SQL Server reporting database (plan: SQL Server hybrid). It runs as its own
// Windows service, "QtecEMS-DB", so a slow or unreachable SQL Server can never
// back-pressure the collector.
//
// Usage:
//
//	emsdb <command> [-config path]
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
)

// version is injected at build time with -ldflags "-X main.version=...".
var version = "dev"

const usageText = `Usage: emsdb <command> [-config path]

Commands:
  validate   load the config, print the plan and exit (0 = valid, 1 = errors)
  run        run in the foreground (or as the Windows service when started by SCM)
  install    install the Windows service "QtecEMS-DB" (admin required)
  uninstall  remove the service (admin required)
  start      start the installed service
  stop       stop the installed service
  status     print the service status
  migrate    apply SQL Server migrations (not implemented yet)
  sync       run one replication cycle (not implemented yet)
  jobs       list the maintenance jobs, or "jobs run <name|all>" to run them once
  backfill   copy history in day-sized chunks (not implemented yet)
  resync     re-copy a table range (not implemented yet)
  verify     compare source and target (not implemented yet)
  version    print version, Go version and platform

Flags:
  -config path   emsdb config file (default: config\emsdb.yaml next to the executable)
`

// notImplemented maps a command to the plan task that delivers it.
var notImplemented = map[string]string{
	"migrate":  "H1/H2: internal/mssql/migrate wiring",
	"sync":     "H4",
	"backfill": "H4",
	"resync":   "H5",
	"verify":   "H5",
}

var commands = map[string]bool{
	"validate": true, "run": true, "install": true, "uninstall": true,
	"start": true, "stop": true, "status": true, "version": true, "jobs": true,
}

// options is the parsed command line.
type options struct {
	command        string
	configPath     string   // absolute
	serviceAccount string   // install only
	args           []string // positional arguments (jobs only)
}

// parseArgs parses "<command> [flags]". exeDir is the directory of the
// executable, used for the default config path.
func parseArgs(args []string, exeDir string) (options, error) {
	if len(args) == 0 {
		return options{}, errors.New("missing command")
	}
	cmd := args[0]
	if cmd == "-h" || cmd == "-help" || cmd == "--help" || cmd == "help" {
		return options{}, flag.ErrHelp
	}
	if _, stub := notImplemented[cmd]; !stub && !commands[cmd] {
		return options{}, fmt.Errorf("unknown command %q", cmd)
	}
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	cfgPath := fs.String("config", "", "emsdb config file")
	account := fs.String("service-account", defaultServiceAccount, `install: service account, or "system" for LocalSystem`)
	if err := fs.Parse(args[1:]); err != nil {
		return options{}, err
	}
	var positional []string
	if cmd == "jobs" {
		// "jobs [list | run <name|all>]": flags may also follow the words.
		for fs.NArg() > 0 {
			positional = append(positional, fs.Arg(0))
			if err := fs.Parse(fs.Args()[1:]); err != nil {
				return options{}, err
			}
		}
	} else if fs.NArg() > 0 {
		return options{}, fmt.Errorf("unexpected argument %q", fs.Arg(0))
	}
	p := *cfgPath
	if p == "" {
		p = filepath.Join(exeDir, "config", "emsdb.yaml")
	}
	abs, err := filepath.Abs(p)
	if err != nil {
		return options{}, fmt.Errorf("resolve config path: %w", err)
	}
	return options{command: cmd, configPath: abs, serviceAccount: *account, args: positional}, nil
}

func exeDir() string {
	exe, err := os.Executable()
	if err != nil {
		return "."
	}
	return filepath.Dir(exe)
}

func versionText() string {
	return fmt.Sprintf("emsdb %s (%s, %s/%s)\n", version, runtime.Version(), runtime.GOOS, runtime.GOARCH)
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	// Commands that are planned but not built answer before flag parsing, so
	// their future flags (--table, --from, ...) never produce a confusing error.
	if len(args) > 0 {
		if task, stub := notImplemented[args[0]]; stub {
			_, _ = fmt.Fprintf(stderr, "emsdb %s: not implemented yet (task %s)\n", args[0], task)
			return 1
		}
	}
	opts, err := parseArgs(args, exeDir())
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			_, _ = io.WriteString(stdout, usageText)
			return 0
		}
		_, _ = fmt.Fprintf(stderr, "emsdb: %v\n\n%s", err, usageText)
		return 2
	}
	switch opts.command {
	case "version":
		_, _ = io.WriteString(stdout, versionText())
		return 0
	case "validate":
		return cmdValidate(opts.configPath, stdout, stderr)
	case "jobs":
		return cmdJobs(opts, stdout, stderr)
	default:
		if err := runServiceCommand(opts, stdout); err != nil {
			_, _ = fmt.Fprintf(stderr, "emsdb %s: %v\n", opts.command, err)
			return 1
		}
		return 0
	}
}
