package main

import (
	"bytes"
	"errors"
	"flag"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/redact"
)

const sentinel = "SENTINEL-PW-123"

func TestParseArgs(t *testing.T) {
	o, err := parseArgs([]string{"validate", "-config", "x.yaml"}, "/exe")
	require.NoError(t, err)
	require.Equal(t, "validate", o.command)
	require.True(t, filepath.IsAbs(o.configPath))

	o, err = parseArgs([]string{"run"}, filepath.Join("/exe"))
	require.NoError(t, err)
	require.Equal(t, "emsdb.yaml", filepath.Base(o.configPath))
	require.Equal(t, "config", filepath.Base(filepath.Dir(o.configPath)))

	_, err = parseArgs(nil, "/exe")
	require.Error(t, err)
	_, err = parseArgs([]string{"bogus"}, "/exe")
	require.ErrorContains(t, err, "unknown command")
	_, err = parseArgs([]string{"--help"}, "/exe")
	require.True(t, errors.Is(err, flag.ErrHelp))
	_, err = parseArgs([]string{"run", "extra"}, "/exe")
	require.ErrorContains(t, err, "unexpected argument")
}

func TestNotImplementedCommands(t *testing.T) {
	for cmd, task := range notImplemented {
		var out, errb bytes.Buffer
		code := run([]string{cmd, "--table", "energy_1m", "--from", "2026-01-01"}, &out, &errb)
		require.Equal(t, 1, code, cmd)
		require.Contains(t, errb.String(), "not implemented yet (task "+task+")", cmd)
	}
	for _, cmd := range []string{"sync", "jobs", "backfill", "resync", "verify", "migrate"} {
		_, ok := notImplemented[cmd]
		require.True(t, ok, cmd)
	}
}

func TestVersionAndHelp(t *testing.T) {
	var out, errb bytes.Buffer
	require.Equal(t, 0, run([]string{"version"}, &out, &errb))
	require.Contains(t, out.String(), "emsdb")
	out.Reset()
	require.Equal(t, 0, run([]string{"help"}, &out, &errb))
	require.Contains(t, out.String(), "Usage: emsdb")
	require.Equal(t, 2, run([]string{"nope"}, &out, &errb))
}

func writeCfg(t *testing.T, body string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "emsdb.yaml")
	require.NoError(t, os.WriteFile(p, []byte(body), 0o600))
	return p
}

func TestValidateCommand(t *testing.T) {
	dir := t.TempDir()
	pw := filepath.Join(dir, "pg.txt")
	require.NoError(t, os.WriteFile(pw, []byte(sentinel), 0o600))
	p := writeCfg(t, `
source: {host: localhost, name: ems, user: r, password_file: `+filepath.ToSlash(pw)+`}
target: {host: localhost, name: ems, auth: windows}
`)
	var out, errb bytes.Buffer
	require.Equal(t, 0, run([]string{"validate", "-config", p}, &out, &errb), errb.String())
	require.Contains(t, out.String(), "config OK")
	require.NotContains(t, out.String()+errb.String(), sentinel)
}

func TestValidateRejectsPasswordKey(t *testing.T) {
	p := writeCfg(t, `
source: {host: localhost, name: ems, user: r, password: `+sentinel+`}
target: {host: localhost, name: ems, auth: windows}
`)
	var out, errb bytes.Buffer
	require.Equal(t, 1, run([]string{"validate", "-config", p}, &out, &errb))
	require.Contains(t, errb.String(), "INVALID")
	require.NotContains(t, out.String()+errb.String(), sentinel)
}

func TestValidateMissingFile(t *testing.T) {
	var out, errb bytes.Buffer
	require.Equal(t, 1, run([]string{"validate", "-config", filepath.Join(t.TempDir(), "nope.yaml")}, &out, &errb))
}

func TestInstallRefusesInvalidConfig(t *testing.T) {
	p := writeCfg(t, "source: {}\n")
	var out, errb bytes.Buffer
	// install checks the config before touching the service manager.
	require.Equal(t, 1, run([]string{"install", "-config", p}, &out, &errb))
	require.Contains(t, errb.String(), "service not installed")
}

func TestServiceConfig(t *testing.T) {
	c := serviceConfig(`C:\x\emsdb.yaml`, `NT SERVICE\QtecEMS-DB`)
	require.Equal(t, "QtecEMS-DB", c.Name)
	require.Equal(t, []string{"run", "-config", `C:\x\emsdb.yaml`}, c.Arguments)
	require.Equal(t, `NT SERVICE\QtecEMS-DB`, c.UserName)
	require.Empty(t, c.Dependencies)
	require.Empty(t, serviceConfig("x", "system").UserName)
	require.Empty(t, serviceConfig("x", "").UserName)
}

// TestSentinelNeverInLogsOrErrors runs the daemon wiring against unreachable
// databases with a sentinel password and checks that neither the log output
// nor any returned error contains it.
func TestSentinelNeverInLogsOrErrors(t *testing.T) {
	dir := t.TempDir()
	pg := filepath.Join(dir, "pg.txt")
	ms := filepath.Join(dir, "ms.txt")
	require.NoError(t, os.WriteFile(pg, []byte(sentinel+"-pg"), 0o600))
	require.NoError(t, os.WriteFile(ms, []byte(sentinel+"-ms"), 0o600))
	cfg, err := config.Parse([]byte(`
source: {host: 127.0.0.1, port: 1, name: ems, user: r, sslmode: disable, connect_timeout: 1s, password_file: `+filepath.ToSlash(pg)+`}
target: {host: 127.0.0.1, port: 1, name: ems, auth: sql, user: u, encrypt: false, connect_timeout: 1s, password_file: `+filepath.ToSlash(ms)+`}
health: {listen: "127.0.0.1:19109"}
`), filepath.Join(dir, "emsdb.yaml"))
	require.NoError(t, err)

	var logBuf bytes.Buffer
	secrets := &redact.Set{}
	log, closer := buildLogger(cfg, true, secrets, &logBuf)
	defer func() { _ = closer.Close() }()

	d, err := newDaemon(cfg, log, secrets)
	require.NoError(t, err)

	// A driver that echoes the password must still be scrubbed in the log.
	log.Info("config", "cfg", cfg, "echo", sentinel+"-pg")
	log.Error("driver", "err", errors.New("login failed: "+sentinel+"-ms"))

	d.check(t.Context())
	d.check(t.Context())
	defer func() { _ = d.dst.Close(); d.src.Close() }()

	out := logBuf.String()
	require.NotContains(t, out, sentinel)
	require.True(t, strings.Contains(out, "not reachable"), out)
	require.Contains(t, out, "***")
}

func TestNewDaemonErrorsHaveNoSecret(t *testing.T) {
	dir := t.TempDir()
	cfg, err := config.Parse([]byte(`
source: {host: localhost, name: ems, user: r, password_file: `+filepath.ToSlash(filepath.Join(dir, "missing.txt"))+`}
target: {host: localhost, name: ems, auth: windows}
`), filepath.Join(dir, "emsdb.yaml"))
	require.NoError(t, err)
	secrets := &redact.Set{}
	log, closer := buildLogger(cfg, true, secrets, &bytes.Buffer{})
	defer func() { _ = closer.Close() }()
	_, err = newDaemon(cfg, log, secrets)
	require.ErrorContains(t, err, "source.password_file")
}
