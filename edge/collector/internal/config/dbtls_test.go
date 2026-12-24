package config

import (
	"os"
	"path/filepath"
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

func TestCheckInstall(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "config")
	require.NoError(t, os.Mkdir(dir, 0o700))
	cfg := &Config{
		Dir:          dir,
		TemplatesDir: filepath.Join(root, "templates"),
		Buffer:       Buffer{Path: filepath.Join(root, "data", "buffer.db")},
		Logging:      Logging{File: filepath.Join(root, "logs", "collector.log")},
		Database: Database{Host: "localhost", Port: 5432, Name: "ems",
			PasswordFile: filepath.Join(root, "secrets", "db-password.txt")},
	}
	assert.Empty(t, cfg.CheckInstall(), "not an install folder: nothing to compare")

	env := filepath.Join(dir, "api.env")
	require.NoError(t, os.WriteFile(env, []byte("# c\nAPI_PORT=3000\nDATABASE_URL=postgres://ems@127.0.0.1:5432/ems\n"), 0o600))
	assert.Empty(t, cfg.CheckInstall(), "matching install")

	cfg.Database.Name = "other"
	cfg.TemplatesDir = filepath.Join(root, "elsewhere")
	cfg.Buffer.Path = filepath.Join(root, "buffer.db")
	cfg.Logging.File = ""
	cfg.Database.PasswordFile = ""
	w := cfg.CheckInstall()
	require.Len(t, w, 4, "%v", w)
	for i, want := range []string{"templates_dir", "buffer.path", "database.password_file is not set", "writes to database localhost:5432/other"} {
		assert.Contains(t, w[i], want)
	}
}
