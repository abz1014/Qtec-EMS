package main

import (
	"bytes"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// TestMain doubles as the fake "node": when APIHOST_FAKE is set the test binary
// behaves like an API (prints its settings, waits for stdin to close, then exits).
func TestMain(m *testing.M) {
	switch os.Getenv("APIHOST_FAKE") {
	case "graceful":
		// like the API: runs until stdin is closed, takes a moment to finish, exits 0
		println("fake-api up DATABASE_URL=" + os.Getenv("DATABASE_URL") + " EXIT=" + os.Getenv(stdinShutdownEnv))
		_, _ = io.Copy(io.Discard, os.Stdin)
		time.Sleep(300 * time.Millisecond)
		println("fake-api closed cleanly")
		os.Exit(0)
	case "stubborn":
		time.Sleep(time.Minute) // ignores stdin
	case "crash":
		os.Exit(3)
	}
	os.Exit(m.Run())
}

func writeFile(t *testing.T, dir, name, body string) string {
	t.Helper()
	p := filepath.Join(dir, name)
	require.NoError(t, os.WriteFile(p, []byte(body), 0o600))
	return p
}

func goodOptions(t *testing.T) options {
	t.Helper()
	d := t.TempDir()
	app := writeFile(t, d, "main.js", "//")
	node := writeFile(t, d, "node.exe", "x")
	env := writeFile(t, d, "api.env", "# comment\nDATABASE_URL=postgres://ems@127.0.0.1:5432/ems\nAPI_PORT=3000\n\nAUTH=on\n")
	return options{command: "validate", node: node, app: app, envFile: env,
		logFile: filepath.Join(d, "logs", "api.log"), logMaxMB: 50, logMaxBackups: 5,
		stopWait: defaultStopWait, workDir: d}
}

func TestParseArgs(t *testing.T) {
	d := t.TempDir()
	o, err := parseArgs([]string{"run", "-node", "n.exe", "-app", filepath.Join(d, "dist", "main.js"),
		"-env-file", "e.env", "-log-file", "l.log"})
	require.NoError(t, err)
	assert.True(t, filepath.IsAbs(o.node) && filepath.IsAbs(o.envFile) && filepath.IsAbs(o.logFile))
	assert.Equal(t, 50, o.logMaxMB)
	assert.Equal(t, 5, o.logMaxBackups)
	assert.Equal(t, 40*time.Second, o.stopWait)
	assert.Equal(t, d, o.workDir, "default workdir is the parent of the folder of the entry file")

	for _, c := range []string{"uninstall", "start", "stop", "status", "version"} {
		_, err := parseArgs([]string{c})
		assert.NoError(t, err, c)
	}
	_, err = parseArgs([]string{"run"})
	assert.ErrorContains(t, err, "-node is required")
	_, err = parseArgs([]string{"bogus"})
	assert.ErrorContains(t, err, "unknown command")
	_, err = parseArgs(nil)
	assert.Error(t, err)
	_, err = parseArgs([]string{"run", "-node", "n", "-app", "a", "-env-file", "e", "-log-file", "l", "-stop-wait", "20s"})
	assert.ErrorContains(t, err, "too short", "a stop wait under 35 s is refused")
	_, err = parseArgs([]string{"run", "-node", "n", "-app", "a", "-env-file", "e", "-log-file", "l", "-stop-wait", "35s"})
	assert.NoError(t, err)
}

func TestServiceConfigRecovery(t *testing.T) {
	o := goodOptions(t)
	o.passwordFile = "p.txt"
	c := serviceConfig(o)
	assert.Equal(t, "QtechEmsApi", c.Name)
	assert.Equal(t, "automatic", c.Option["StartType"])
	assert.Equal(t, "restart", c.Option["OnFailure"])
	assert.Equal(t, "run", c.Arguments[0])
	assert.Contains(t, c.Arguments, "-password-file")
	assert.Empty(t, c.Dependencies)
	// the arguments hold paths only: never a password
	assert.NotContains(t, strings.Join(c.Arguments, " "), "postgres://")
}

func TestLoadSpecInjectsPasswordOnlyInMemory(t *testing.T) {
	o := goodOptions(t)
	o.passwordFile = writeFile(t, filepath.Dir(o.app), "pw.txt", "p@ss/w:rd#1\r\nsecond line ignored\n")
	sp, err := loadSpec(o)
	require.NoError(t, err)
	assert.Contains(t, sp.Settings["DATABASE_URL"], "ems:p%40ss%2Fw%3Ard%231@127.0.0.1:5432/ems")
	assert.Contains(t, sp.Env, stdinShutdownEnv+"=1")
	// the plan never prints the password or the URL
	plan := sp.describe(o)
	assert.NotContains(t, plan, "p%40ss")
	assert.NotContains(t, plan, "p@ss")
	assert.Contains(t, plan, "DATABASE_URL")
}

func TestLoadSpecRefusals(t *testing.T) {
	o := goodOptions(t)
	// password inside the env file
	bad := writeFile(t, filepath.Dir(o.app), "bad.env", "DATABASE_URL=postgres://ems:secret@127.0.0.1/ems\n")
	o2 := o
	o2.envFile = bad
	_, err := loadSpec(o2)
	assert.ErrorContains(t, err, "must not contain a password")
	assert.NotContains(t, err.Error(), "secret")

	// missing DATABASE_URL, bad line, reserved key, missing node, empty password file
	for body, want := range map[string]string{
		"API_PORT=1\n":            "DATABASE_URL is missing",
		"this is not a setting\n": "expected KEY=VALUE",
		"DATABASE_URL=postgres://u@h/d\n" + stdinShutdownEnv + "=1\n": "set by apihost",
	} {
		o3 := o
		o3.envFile = writeFile(t, filepath.Dir(o.app), "x.env", body)
		_, err := loadSpec(o3)
		assert.ErrorContains(t, err, want)
	}
	o4 := o
	o4.node = filepath.Join(t.TempDir(), "missing.exe")
	_, err = loadSpec(o4)
	assert.ErrorContains(t, err, "node")
	o5 := o
	o5.passwordFile = writeFile(t, filepath.Dir(o.app), "empty.txt", "  \n")
	_, err = loadSpec(o5)
	assert.ErrorContains(t, err, "empty")
}

func TestRunValidateAndUsage(t *testing.T) {
	var out, errb bytes.Buffer
	assert.Equal(t, 0, run([]string{"--help"}, &out, &errb))
	assert.Contains(t, out.String(), "QtechEmsApi")
	assert.Equal(t, 2, run([]string{"bogus"}, &out, &errb))
	o := goodOptions(t)
	out.Reset()
	args := []string{"validate", "-node", o.node, "-app", o.app, "-env-file", o.envFile, "-log-file", o.logFile}
	assert.Equal(t, 0, run(args, &out, &errb))
	assert.Contains(t, out.String(), "settings:")
	errb.Reset()
	args[2] = filepath.Join(t.TempDir(), "nope.exe")
	assert.Equal(t, 1, run(args, &out, &errb))
	assert.Contains(t, errb.String(), "INVALID")
}

// syncBuf is a goroutine-safe buffer (the child's output is copied in the background).
type syncBuf struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuf) Write(p []byte) (int, error) { s.mu.Lock(); defer s.mu.Unlock(); return s.b.Write(p) }
func (s *syncBuf) String() string              { s.mu.Lock(); defer s.mu.Unlock(); return s.b.String() }

func fakeProgram(t *testing.T, mode string, stopWait time.Duration) (*program, *syncBuf, *atomic.Int32) {
	t.Helper()
	self, err := os.Executable()
	require.NoError(t, err)
	out := &syncBuf{}
	exitCode := &atomic.Int32{}
	exitCode.Store(-1)
	sp := &spec{Node: self, App: "-test.run=XXX_none", WorkDir: t.TempDir(),
		Env: append(os.Environ(), "APIHOST_FAKE="+mode, "DATABASE_URL=postgres://u:pw@h/d", stdinShutdownEnv+"=1")}
	p := &program{sp: sp, log: slog.New(slog.NewJSONHandler(out, nil)), out: out, stopWait: stopWait,
		exit: func(c int) { exitCode.Store(int32(c)) }}
	return p, out, exitCode
}

func TestStopClosesStdinAndWaitsForCleanExit(t *testing.T) {
	p, out, exitCode := fakeProgram(t, "graceful", 10*time.Second)
	require.NoError(t, p.Start(nil))
	require.Eventually(t, func() bool { return strings.Contains(out.String(), "fake-api up") }, 5*time.Second, 20*time.Millisecond)
	start := time.Now()
	require.NoError(t, p.Stop(nil))
	assert.Less(t, time.Since(start), 5*time.Second)
	assert.Contains(t, out.String(), "fake-api closed cleanly", "Stop waited for the API to finish by itself")
	assert.Contains(t, out.String(), "EXIT=1")
	assert.Contains(t, out.String(), "api process ended")
	assert.Contains(t, out.String(), "exit_code", "the log names the exit code of the API")
	assert.EqualValues(t, -1, exitCode.Load(), "a requested stop is not a failure exit")
}

func TestStopKillsAfterGracePeriod(t *testing.T) {
	p, out, exitCode := fakeProgram(t, "stubborn", 800*time.Millisecond)
	require.NoError(t, p.Start(nil))
	start := time.Now()
	require.NoError(t, p.Stop(nil))
	assert.GreaterOrEqual(t, time.Since(start), 700*time.Millisecond)
	assert.Contains(t, out.String(), "did not stop within the grace period")
	assert.EqualValues(t, -1, exitCode.Load())
}

func TestUnexpectedExitFailsTheServiceSoItRestarts(t *testing.T) {
	p, _, exitCode := fakeProgram(t, "crash", time.Second)
	require.NoError(t, p.Start(nil))
	require.Eventually(t, func() bool { return exitCode.Load() == 1 }, 5*time.Second, 20*time.Millisecond)
}
