package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/certtest"
)

func TestTransportProblem(t *testing.T) {
	for _, h := range []string{"localhost", "LocalHost.", "127.0.0.1", "127.8.0.1", "::1", "/var/run/postgresql", "localhost,127.0.0.1"} {
		for _, mode := range []string{"disable", "prefer", "require", "verify-full"} {
			assert.NoError(t, Database{Host: h, SSLMode: mode}.TransportProblem(), "%s %s", h, mode)
		}
	}
	for _, h := range []string{"db.example.internal", "10.0.0.5", "localhost,10.0.0.5", "localhost.example.com"} {
		for _, mode := range []string{"disable", "allow", "prefer", "require", "verify-ca"} {
			err := Database{Host: h, SSLMode: mode}.TransportProblem()
			require.Error(t, err, "%s %s", h, mode)
			assert.Contains(t, err.Error(), "sslmode: verify-full")
			assert.Contains(t, err.Error(), `C:\ProgramData\QtecEMS\certs`)
		}
		assert.NoError(t, Database{Host: h, SSLMode: "verify-full"}.TransportProblem())
	}
}

// A remote site that uses prefer must still load: it has to start and buffer.
func TestRemotePreferStillLoads(t *testing.T) {
	cfg, err := Parse([]byte("site: {id: s}\ndatabase: {host: db.example.internal, name: x, user: u}\n"+
		"connections: [{id: c, type: modbus_tcp, host: h}]\ndevices: [{id: d, connection: c, unit_id: 1, template: t}]\n"),
		filepath.Join(t.TempDir(), "site.yaml"))
	require.NoError(t, err)
	require.Error(t, cfg.Database.TransportProblem())
}

func TestCheckCAFile(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	year := 365 * 24 * time.Hour
	write := func(name string, b []byte) string {
		p := filepath.Join(dir, name)
		require.NoError(t, os.WriteFile(p, b, 0o600))
		return p
	}
	good := certtest.NewCA(t, "good", now.Add(year))
	soon := certtest.NewCA(t, "soon", now.Add(10*24*time.Hour))
	old := certtest.NewCA(t, "old", now.Add(-time.Hour))

	w, err := CheckCAFile(write("good.pem", good.PEM), now)
	require.NoError(t, err)
	assert.Empty(t, w)

	w, err = CheckCAFile(write("soon.pem", soon.PEM), now)
	require.NoError(t, err)
	require.Len(t, w, 1)
	assert.Contains(t, w[0], "expires soon")

	// an expired certificate next to a good one (a rotated bundle) only warns
	w, err = CheckCAFile(write("bundle.pem", append(append([]byte{}, old.PEM...), good.PEM...)), now)
	require.NoError(t, err)
	require.Len(t, w, 1)
	assert.Contains(t, w[0], "expired on")

	for name, c := range map[string]struct{ path, want string }{
		"missing":   {filepath.Join(dir, "nope.pem"), "is missing"},
		"folder":    {dir, "cannot be read"},
		"text":      {write("text.pem", []byte("not a certificate")), "holds no PEM certificate"},
		"damaged":   {write("damaged.pem", []byte("-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n")), "damaged certificate"},
		"expired":   {write("old.pem", old.PEM), "expired on"},
		"not valid": {write("future.pem", certtest.NewCA(t, "future", now.Add(20*year)).PEM), "not valid before"},
	} {
		_, err := CheckCAFile(c.path, now)
		require.Error(t, err, name)
		assert.Contains(t, err.Error(), c.want, name)
	}
}

func TestTransportProblemAdvice(t *testing.T) {
	name, err := os.Hostname()
	require.NoError(t, err)
	for _, h := range []string{name, strings.ToUpper(name), name + ".example.internal"} {
		err := Database{Host: h, SSLMode: "prefer"}.TransportProblem()
		require.Error(t, err, "%s: the rule stays strict", h)
		assert.Contains(t, err.Error(), "looks like this PC's own name")
		assert.Contains(t, err.Error(), "set host: localhost")
	}
	err = Database{Host: "db.example.internal", SSLMode: "prefer"}.TransportProblem()
	require.Error(t, err)
	assert.NotContains(t, err.Error(), "own name")
	assert.Contains(t, err.Error(), "set host: localhost")
}

func TestCAFileMessagesShowPlainPaths(t *testing.T) {
	p := filepath.Join(t.TempDir(), "certs", "nope.pem")
	_, err := CheckCAFile(p, time.Now())
	require.Error(t, err)
	assert.Contains(t, err.Error(), `database.sslrootcert "`+p+`" is missing`)
}
