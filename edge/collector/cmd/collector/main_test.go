package main

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"log/slog"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
)

const devConfig = "../../config/site.dev.yaml"

func TestParseArgs(t *testing.T) {
	exe := filepath.Join(t.TempDir(), "bin")
	o, err := parseArgs([]string{"run"}, exe)
	require.NoError(t, err)
	assert.Equal(t, "run", o.command)
	assert.Equal(t, filepath.Join(exe, "config", "site.yaml"), o.configPath)
	assert.True(t, filepath.IsAbs(o.configPath))

	o, err = parseArgs([]string{"validate", "-config", "x.yaml"}, exe)
	require.NoError(t, err)
	abs, _ := filepath.Abs("x.yaml")
	assert.Equal(t, abs, o.configPath)

	o, err = parseArgs([]string{"install", "-config=rel/site.yaml"}, exe)
	require.NoError(t, err)
	assert.True(t, filepath.IsAbs(o.configPath))
	assert.True(t, strings.HasSuffix(o.configPath, filepath.Join("rel", "site.yaml")))

	for _, c := range []string{"install", "uninstall", "start", "stop", "status", "version"} {
		_, err := parseArgs([]string{c}, exe)
		assert.NoError(t, err, c)
	}

	_, err = parseArgs(nil, exe)
	assert.Error(t, err)
	_, err = parseArgs([]string{"bogus"}, exe)
	assert.ErrorContains(t, err, "unknown command")
	_, err = parseArgs([]string{"run", "extra"}, exe)
	assert.ErrorContains(t, err, "unexpected argument")
	_, err = parseArgs([]string{"run", "-nope"}, exe)
	assert.Error(t, err)
	_, err = parseArgs([]string{"--help"}, exe)
	assert.True(t, errors.Is(err, flag.ErrHelp))
}

func TestRunUsageExitCodes(t *testing.T) {
	var out, errb bytes.Buffer
	assert.Equal(t, 2, run([]string{"bogus"}, &out, &errb))
	assert.Contains(t, errb.String(), "Usage: collector")
	out.Reset()
	assert.Equal(t, 0, run([]string{"help"}, &out, &errb))
	assert.Contains(t, out.String(), "validate")
}

func TestVersionOutput(t *testing.T) {
	var out, errb bytes.Buffer
	require.Equal(t, 0, run([]string{"version"}, &out, &errb))
	s := out.String()
	assert.Contains(t, s, "collector "+version)
	assert.Contains(t, s, runtime.Version())
	assert.Contains(t, s, runtime.GOOS+"/"+runtime.GOARCH)
	assert.Equal(t, "dev", version)
}

func TestValidateDevConfig(t *testing.T) {
	var out, errb bytes.Buffer
	require.Equal(t, 0, run([]string{"validate", "-config", devConfig}, &out, &errb), errb.String())
	s := out.String()
	assert.Contains(t, s, "4 devices")
	assert.Equal(t, 4, strings.Count(s, "5 blocks"))
	for _, want := range []string{"device mtr-10: unit 10", "device mtr-13: unit 13", "35 tags",
		"block basic", "fc3 wire start 2999 count 112 rate fast",
		"block energy", "wire start 3203 count 24 rate slow", "block demand", "block apparent", "wire start 3235 count 4 rate slow", "block thd", "wire start 21299 count 26 rate slow",
		"4 requests per fast cycle", "16 per slow cycle", "[REDACTED]"} {
		assert.Contains(t, s, want)
	}
}

func TestValidateErrors(t *testing.T) {
	var out, errb bytes.Buffer
	assert.Equal(t, 1, cmdValidate(filepath.Join(t.TempDir(), "missing.yaml"), &out, &errb))
	assert.Contains(t, errb.String(), "INVALID")

	// A non-loopback health listen address must be rejected with a clear message.
	_, err := config.Parse([]byte("health:\n  listen: 0.0.0.0:9108\n"), devConfig)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "health.listen")
}

func TestServiceConfig(t *testing.T) {
	c := serviceConfig(`C:\ems\config\site.yaml`)
	assert.Equal(t, "QtechEmsCollector", c.Name)
	assert.Equal(t, "Q-Tech EMS Collector", c.DisplayName)
	assert.NotEmpty(t, c.Description)
	assert.Equal(t, []string{"run", "-config", `C:\ems\config\site.yaml`}, c.Arguments)
	assert.Empty(t, c.Dependencies, "must not depend on PostgreSQL")
	assert.Equal(t, "automatic", c.Option["StartType"])
	assert.Equal(t, "restart", c.Option["OnFailure"])
	assert.Equal(t, "10s", c.Option["OnFailureDelayDuration"])
	assert.Equal(t, 86400, c.Option["OnFailureResetPeriod"])
}

type fakeRunner struct {
	started chan struct{}
	err     error
	stopped atomic.Bool
	delay   time.Duration
}

func (f *fakeRunner) Run(ctx context.Context) error {
	close(f.started)
	if f.err != nil {
		return f.err
	}
	<-ctx.Done()
	time.Sleep(f.delay)
	f.stopped.Store(true)
	return nil
}

func testProgram(r *fakeRunner) (*program, *bytes.Buffer) {
	var buf bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&buf, nil))
	p := newProgram(&config.Config{}, log)
	p.newApp = func() (runner, error) { return r, nil }
	return p, &buf
}

func TestProgramStartStop(t *testing.T) {
	r := &fakeRunner{started: make(chan struct{}), delay: 50 * time.Millisecond}
	p, _ := testProgram(r)
	require.NoError(t, p.Start(nil))
	<-r.started
	require.NoError(t, p.Stop(nil))
	assert.True(t, r.stopped.Load(), "Stop waits for Run to return")
}

func TestProgramUnexpectedExit(t *testing.T) {
	r := &fakeRunner{started: make(chan struct{}), err: errors.New("boom")}
	p, buf := testProgram(r)
	code := make(chan int, 1)
	p.exit = func(c int) { code <- c }
	require.NoError(t, p.Start(nil))
	select {
	case c := <-code:
		assert.Equal(t, 1, c)
	case <-time.After(2 * time.Second):
		t.Fatal("process did not exit on unexpected Run error")
	}
	assert.Contains(t, buf.String(), "boom")
}

func TestProgramStartFailure(t *testing.T) {
	p, _ := testProgram(&fakeRunner{})
	p.newApp = func() (runner, error) { return nil, errors.New("no buffer") }
	assert.ErrorContains(t, p.Start(nil), "no buffer")
	assert.NoError(t, p.Stop(nil))
}

func TestNewLoggerWritesFileAndRedacts(t *testing.T) {
	cfg, err := config.Load(devConfig)
	require.NoError(t, err)
	cfg.Logging.File = filepath.Join(t.TempDir(), "logs", "c.log")
	cfg.Database.PasswordEnv = "EMS_TEST_PW_NEVER_SET"
	l, closer := newLogger(cfg, false)
	l.Info("hello", "config", cfg, "db", cfg.Database)
	require.NoError(t, closer.Close())
	data, err := readFile(cfg.Logging.File)
	require.NoError(t, err)
	assert.Contains(t, data, `"msg":"hello"`)
	assert.Contains(t, data, "REDACTED")
	assert.Equal(t, slog.LevelDebug, parseLevel("debug"))
	assert.Equal(t, slog.LevelInfo, parseLevel("nonsense"))
}
