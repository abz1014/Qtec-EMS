package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

const base = `
source: {host: localhost, name: ems, user: r, password_file: pg.txt}
target: {host: localhost, name: ems, auth: windows}
`

func parse(t *testing.T, y string) (*Config, error) {
	t.Helper()
	return Parse([]byte(y), filepath.Join(t.TempDir(), "emsdb.yaml"))
}

func mustFail(t *testing.T, y string, want ...string) {
	t.Helper()
	_, err := parse(t, y)
	require.Error(t, err)
	for _, w := range want {
		require.Contains(t, err.Error(), w)
	}
}

func TestDefaults(t *testing.T) {
	c, err := parse(t, base)
	require.NoError(t, err)
	require.Equal(t, EnginePostgres, c.Source.Engine)
	require.Equal(t, 5432, c.Source.Port)
	require.Equal(t, EngineSQLServer, c.Target.Engine)
	require.True(t, c.Target.Encrypt, "encrypt defaults to true")
	require.False(t, c.Target.TrustServerCertificate)
	require.Equal(t, 10, c.Target.MaxDBSizeGB)
	require.Equal(t, time.Minute, c.Sync.Interval)
	require.Equal(t, 5000, c.Sync.BatchRows)
	require.Equal(t, 200000, c.Sync.MaxRowsPerCycle)
	require.Equal(t, 15*time.Minute, c.Sync.Overlap)
	require.Equal(t, 2, c.Reconcile.HourlyDays)
	require.Equal(t, 10, c.Reconcile.DailyDays)
	require.Equal(t, "02:30", c.Reconcile.DailyAt)
	require.Equal(t, "03:30", c.Jobs.RetentionAt)
	require.Equal(t, "sunday", c.Jobs.ReorganizeWeekday)
	require.Equal(t, "127.0.0.1:9109", c.Health.Listen)
	require.Equal(t, 15*time.Minute, c.Health.MaxLag)
	require.Equal(t, 26*time.Hour, c.Health.ReconcileMaxAge)
	require.Len(t, c.EnabledStreams(), len(StreamNames))
	require.True(t, filepath.IsAbs(c.Source.PasswordFile), "password_file resolved against the config dir")
}

func TestExampleConfigIsValid(t *testing.T) {
	_, err := Load(filepath.Join("..", "..", "..", "config", "emsdb.example.yaml"))
	require.NoError(t, err)
}

func TestRejectsPasswordKeyAnywhere(t *testing.T) {
	mustFail(t, `
source: {host: localhost, name: ems, user: r, password: hunter2}
target: {host: localhost, name: ems, auth: windows}
`, "source.password", "password_file")
	mustFail(t, base+"extra:\n  nested:\n    - {Password: x}\n", "password")
	mustFail(t, `
source: {host: localhost, name: ems, user: r, password_file: pg.txt}
target: {host: localhost, name: ems, auth: sql, user: u, password: s3cret}
`, "target.password")
}

func TestPasswordRejectionDoesNotEchoValue(t *testing.T) {
	_, err := parse(t, `
source: {host: localhost, name: ems, user: r, password: SENTINEL-PW-123}
target: {host: localhost, name: ems, auth: windows}
`)
	require.Error(t, err)
	require.NotContains(t, err.Error(), "SENTINEL-PW-123")
}

func TestUnknownKeyRejected(t *testing.T) {
	mustFail(t, base+"bogus: 1\n", "bogus")
}

func TestEnginesFixed(t *testing.T) {
	mustFail(t, strings.Replace(base, "source: {", "source: {engine: mysql, ", 1), "source.engine")
	mustFail(t, strings.Replace(base, "target: {", "target: {engine: postgres, ", 1), "target.engine")
}

func TestTrustServerCertificateOnlyLoopback(t *testing.T) {
	remote := func(host string, trust string) string {
		return `
source: {host: localhost, name: ems, user: r, password_file: pg.txt}
target: {host: ` + host + `, name: ems, auth: windows, trust_server_certificate: ` + trust + `}
`
	}
	for _, h := range []string{"localhost", "127.0.0.1", "127.1.2.3", "'::1'", "'(local)'", "'.'"} {
		_, err := parse(t, remote(h, "true"))
		require.NoError(t, err, h)
	}
	for _, h := range []string{"sql.example.com", "10.0.0.5", "myhost"} {
		mustFail(t, remote(h, "true"), "trust_server_certificate")
		_, err := parse(t, remote(h, "false"))
		require.NoError(t, err, h)
	}
}

func TestEncryptFalseOnlyLoopback(t *testing.T) {
	mustFail(t, `
source: {host: localhost, name: ems, user: r, password_file: pg.txt}
target: {host: sql.example.com, name: ems, auth: windows, encrypt: false}
`, "target.encrypt")
	_, err := parse(t, strings.Replace(base, "auth: windows", "auth: windows, encrypt: false", 1))
	require.NoError(t, err)
}

func TestAuthRules(t *testing.T) {
	mustFail(t, strings.Replace(base, "auth: windows", "auth: sql", 1), "target.user", "target.password_file")
	mustFail(t, strings.Replace(base, "auth: windows", "auth: kerberos", 1), "target.auth")
	mustFail(t, strings.Replace(base, "auth: windows", "auth: windows, user: u", 1), "windows auth")
	c, err := parse(t, strings.Replace(base, "auth: windows", "auth: sql, user: ems_sync, password_file: ms.txt", 1))
	require.NoError(t, err)
	require.Equal(t, AuthSQL, c.Target.Auth)
}

func TestSourceRequiresPasswordFile(t *testing.T) {
	mustFail(t, `
source: {host: localhost, name: ems, user: r}
target: {host: localhost, name: ems, auth: windows}
`, "source.password_file")
}

func TestInstanceAndPortExclusive(t *testing.T) {
	mustFail(t, strings.Replace(base, "auth: windows", "auth: windows, instance: SQLEXPRESS, port: 1433", 1), "instance")
}

func TestHealthMustBeLoopback(t *testing.T) {
	mustFail(t, base+"health: {listen: 0.0.0.0:9109}\n", "health.listen")
	mustFail(t, base+"health: {listen: 192.168.1.5:9109}\n", "loopback")
	mustFail(t, base+"health: {listen: 127.0.0.1}\n", "health.listen")
	_, err := parse(t, base+"health: {listen: '[::1]:9109'}\n")
	require.NoError(t, err)
}

func TestStreamsValidation(t *testing.T) {
	mustFail(t, base+"sync: {streams: {nope: replicate}}\n", "sync.streams.nope")
	mustFail(t, base+"sync: {streams: {event: sometimes}}\n", "sync.streams.event")
	mustFail(t, base+"sync: {streams: {meta: off}}\n", "meta cannot be off")
	c, err := parse(t, base+"sync: {streams: {event: off, energy_1m: verify}}\n")
	require.NoError(t, err)
	require.Equal(t, ModeOff, c.Sync.Streams["event"])
	require.Equal(t, ModeVerify, c.Sync.Streams["energy_1m"])
	require.Equal(t, ModeReplicate, c.Sync.Streams["sample_1m"], "unlisted streams keep the default")
	require.NotContains(t, c.EnabledStreams(), "event")
}

func TestSyncLimits(t *testing.T) {
	mustFail(t, base+"sync: {interval: 0s}\n", "sync.interval")
	mustFail(t, base+"sync: {batch_rows: 0}\n", "sync.batch_rows")
	mustFail(t, base+"sync: {batch_rows: 5000, max_rows_per_cycle: 100}\n", "max_rows_per_cycle")
}

func TestReconcileLookbackBelowRetention(t *testing.T) {
	mustFail(t, base+"reconcile: {daily_days: 90}\n", "retention")
	mustFail(t, base+"reconcile: {weekly_days: 365}\n", "retention")
	mustFail(t, base+"reconcile: {daily_at: '25:99'}\n", "reconcile.daily_at")
	mustFail(t, base+"reconcile: {hourly_days: 5, daily_days: 3}\n", "hourly_days")
	_, err := parse(t, base+"reconcile: {weekly_days: 35}\n")
	require.NoError(t, err)
}

func TestJobsValidation(t *testing.T) {
	mustFail(t, base+"jobs: {retention_at: '3pm'}\n", "jobs.retention_at")
	mustFail(t, base+"jobs: {reorganize_weekday: someday}\n", "jobs.reorganize_weekday")
}

func TestReportsAllProblems(t *testing.T) {
	_, err := parse(t, `
source: {host: '', name: '', user: r, password_file: pg.txt}
target: {host: localhost, name: ems, auth: nope}
`)
	var ve *ValidationError
	require.ErrorAs(t, err, &ve)
	require.GreaterOrEqual(t, len(ve.Issues), 3)
}

func TestEmptyFile(t *testing.T) {
	mustFail(t, "", "empty")
}

func TestSecretFile(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "pw.txt")
	require.NoError(t, os.WriteFile(p, []byte("\xef\xbb\xbf  s3cret-value \r\n"), 0o600))
	pw, err := ReadSecretFile(p, "x")
	require.NoError(t, err)
	require.Equal(t, "s3cret-value", pw, "BOM, spaces and CRLF are trimmed")

	require.NoError(t, os.WriteFile(p, []byte(" \n"), 0o600))
	_, err = ReadSecretFile(p, "x")
	require.ErrorContains(t, err, "empty")

	_, err = ReadSecretFile(filepath.Join(dir, "missing.txt"), "source.password_file")
	require.ErrorContains(t, err, "source.password_file")
	_, err = ReadSecretFile("", "source.password_file")
	require.Error(t, err)
}

func TestWindowsAuthHasNoPassword(t *testing.T) {
	c, err := parse(t, base)
	require.NoError(t, err)
	pw, err := c.Target.Password()
	require.NoError(t, err)
	require.Empty(t, pw)
}

func TestConfigStringsNeverContainPassword(t *testing.T) {
	const sentinel = "SENTINEL-PW-123"
	dir := t.TempDir()
	pgf := filepath.Join(dir, "pg.txt")
	msf := filepath.Join(dir, "ms.txt")
	require.NoError(t, os.WriteFile(pgf, []byte(sentinel), 0o600))
	require.NoError(t, os.WriteFile(msf, []byte(sentinel+"-ms"), 0o600))
	c, err := Parse([]byte(`
source: {host: localhost, name: ems, user: r, password_file: `+filepath.ToSlash(pgf)+`}
target: {host: localhost, name: ems, auth: sql, user: u, password_file: `+filepath.ToSlash(msf)+`}
`), filepath.Join(dir, "emsdb.yaml"))
	require.NoError(t, err)
	pw, err := c.Source.Password()
	require.NoError(t, err)
	require.Equal(t, sentinel, pw)
	for _, s := range []string{c.String(), c.Source.String(), c.Target.String(), c.Source.GoString(), c.Target.GoString(), c.GoString()} {
		require.NotContains(t, s, sentinel)
		require.Contains(t, s, redacted)
	}
}
