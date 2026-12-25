// Command collector is the Q-Tech EMS edge collector: it polls Modbus meters
// read-only and stores readings in PostgreSQL/TimescaleDB, buffering locally
// while the database is unreachable.
//
// Usage:
//
//	collector <run|install|uninstall|start|stop|status|validate|version> [-config path]
//	collector <dump|commission> -device ID [flags]   (read-only commissioning help)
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

const usageText = `Usage: collector <command> [-config path]

Commands:
  run        run in the foreground (or as the Windows service when started by SCM)
  install    install the Windows service "QtechEmsCollector" (admin required)
  uninstall  remove the service (admin required)
  start      start the installed service
  stop       stop the installed service
  status     print the service status
  validate   load the config, print the poll plan and exit (0 = valid, 1 = errors,
             3 = runs, but cannot connect to the database securely)
  version    print version, Go version and platform
  dump       read-only raw register dump of one meter (see "collector dump -h")
  commission read-only commissioning report of one meter (see "collector commission -h")

Flags:
  -config path   site config file (default: config\site.yaml next to the executable)
`

var commands = map[string]bool{
	"run": true, "install": true, "uninstall": true, "start": true,
	"stop": true, "status": true, "validate": true, "version": true,
}

// options is the parsed command line.
type options struct {
	command    string
	configPath string // absolute
}

// parseArgs parses "<command> [-config path]". exeDir is the directory of the
// executable, used for the default config path.
func parseArgs(args []string, exeDir string) (options, error) {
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
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	cfgPath := fs.String("config", "", "site config file")
	if err := fs.Parse(args[1:]); err != nil {
		return options{}, err
	}
	if fs.NArg() > 0 {
		return options{}, fmt.Errorf("unexpected argument %q", fs.Arg(0))
	}
	p := *cfgPath
	if p == "" {
		p = defaultConfigPath(exeDir)
	}
	abs, err := filepath.Abs(p)
	if err != nil {
		return options{}, fmt.Errorf("resolve config path: %w", err)
	}
	return options{command: cmd, configPath: abs}, nil
}

// defaultConfigPath is config\site.yaml next to the executable (a Windows
// service starts in System32, so the working directory is never used).
func defaultConfigPath(exeDir string) string {
	return filepath.Join(exeDir, "config", "site.yaml")
}

func exeDir() string {
	exe, err := os.Executable()
	if err != nil {
		return "."
	}
	return filepath.Dir(exe)
}

func versionText() string {
	return fmt.Sprintf("collector %s (%s, %s/%s)\n", version, runtime.Version(), runtime.GOOS, runtime.GOARCH)
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	if len(args) > 0 && isProbeCommand(args[0]) {
		return cmdProbe(args[0], args[1:], stdout, stderr)
	}
	opts, err := parseArgs(args, exeDir())
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			_, _ = io.WriteString(stdout, usageText)
			return 0
		}
		_, _ = fmt.Fprintf(stderr, "collector: %v\n\n%s", err, usageText)
		return 2
	}
	switch opts.command {
	case "version":
		_, _ = io.WriteString(stdout, versionText())
		return 0
	case "validate":
		return cmdValidate(opts.configPath, stdout, stderr)
	default:
		if err := runServiceCommand(opts, stdout); err != nil {
			_, _ = fmt.Fprintf(stderr, "collector %s: %v\n", opts.command, err)
			return 1
		}
		return 0
	}
}
