package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/certtest"
)

func TestValidateDatabaseSecurity(t *testing.T) {
	base, err := os.ReadFile("../../config/site.dev.yaml")
	require.NoError(t, err)
	tpl, err := filepath.Abs("../../templates")
	require.NoError(t, err)
	text := strings.ReplaceAll(string(base), "\r\n", "\n")
	require.Contains(t, text, "host: localhost")
	require.Contains(t, text, "sslmode: disable")
	require.Contains(t, text, "templates_dir: ../templates")
	text = strings.Replace(text, "templates_dir: ../templates", "templates_dir: '"+filepath.ToSlash(tpl)+"'", 1)

	dir := t.TempDir()
	good := certtest.NewCA(t, "good", time.Now().Add(365*24*time.Hour)).Write(t, filepath.Join(dir, "good.pem"))
	soon := certtest.NewCA(t, "soon", time.Now().Add(24*time.Hour)).Write(t, filepath.Join(dir, "soon.pem"))
	old := certtest.NewCA(t, "old", time.Now().Add(-time.Hour)).Write(t, filepath.Join(dir, "old.pem"))
	full := func(ca string) string { return "sslmode: verify-full\n  sslrootcert: '" + filepath.ToSlash(ca) + "'" }

	for name, c := range map[string]struct {
		host, ssl string
		code      int
		want      string
	}{
		"same PC unchanged":       {"localhost", "sslmode: disable", 0, ""},
		"same PC prefer":          {"127.0.0.1", "sslmode: prefer", 0, ""},
		"remote prefer":           {"db.example.internal", "sslmode: prefer", 3, "must be verify-full"},
		"remote good":             {"db.example.internal", full(good), 0, ""},
		"remote expires soon":     {"db.example.internal", full(soon), 0, "expires soon"},
		"remote expired":          {"db.example.internal", full(old), 3, "expired on"},
		"remote missing":          {"db.example.internal", full(filepath.Join(dir, "nope.pem")), 3, "is missing"},
		"same PC missing":         {"localhost", full(filepath.Join(dir, "nope.pem")), 3, "is missing"},
		"remote no CA file named": {"db.example.internal", "sslmode: verify-full", 0, "database.sslrootcert is not set"},
	} {
		y := strings.Replace(text, "host: localhost", "host: "+c.host, 1)
		y = strings.Replace(y, "sslmode: disable", c.ssl, 1)
		p := filepath.Join(t.TempDir(), "site.yaml")
		require.NoError(t, os.WriteFile(p, []byte(y), 0o600))
		var out, errOut bytes.Buffer
		assert.Equal(t, c.code, cmdValidate(p, &out, &errOut), "%s: %s%s", name, out.String(), errOut.String())
		assert.Contains(t, out.String()+errOut.String(), c.want, name)
		if c.code == exitInsecure {
			assert.Contains(t, errOut.String(), "CANNOT CONNECT SECURELY: ", name)
			assert.Contains(t, errOut.String(), "the collector can run", name)
			assert.NotContains(t, errOut.String(), "INVALID", name)
			assert.Contains(t, out.String(), "config OK", name)
		}
		if c.want == "" {
			assert.NotContains(t, out.String()+errOut.String(), "sslrootcert", name)
			assert.Empty(t, errOut.String(), name)
		}
	}
}

// A config that is wrong in any other way stays exit code 1.
func TestValidateInvalidIsNotExit3(t *testing.T) {
	p := filepath.Join(t.TempDir(), "site.yaml")
	require.NoError(t, os.WriteFile(p, []byte("database: {host: db.example.internal}\n"), 0o600))
	var out, errOut bytes.Buffer
	assert.Equal(t, 1, cmdValidate(p, &out, &errOut))
	assert.Contains(t, errOut.String(), "INVALID")
	var usage bytes.Buffer
	assert.Equal(t, 0, run([]string{"help"}, &usage, &errOut))
	assert.Contains(t, usage.String(), "3 = ")
}

// validate run on the site.yaml of an install (api.env next to it).
func TestValidateInInstallFolder(t *testing.T) {
	root := t.TempDir()
	for _, d := range []string{"config", "templates", "secrets"} {
		require.NoError(t, os.Mkdir(filepath.Join(root, d), 0o700))
	}
	tpl, err := os.ReadFile("../../templates/schneider_pm5500.yaml")
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(root, "templates", "schneider_pm5500.yaml"), tpl, 0o600))
	require.NoError(t, os.WriteFile(filepath.Join(root, "secrets", "db-password.txt"), []byte("x"), 0o600))
	require.NoError(t, os.WriteFile(filepath.Join(root, "config", "api.env"),
		[]byte("DATABASE_URL=postgres://ems@127.0.0.1/ems\n"), 0o600))
	slash := filepath.ToSlash(root)
	site := func(name, user string) string {
		return "site: {id: s}\n" +
			"database: {host: localhost, name: " + name + ", user: " + user + ", password_file: '" + slash + "/secrets/db-password.txt', sslmode: disable}\n" +
			"templates_dir: '" + slash + "/templates'\n" +
			"buffer: {path: '" + slash + "/data/buffer.db'}\n" +
			"logging: {file: '" + slash + "/logs/collector.log'}\n" +
			"connections: [{id: c, type: modbus_tcp, host: 127.0.0.1}]\n" +
			"devices: [{id: d, connection: c, unit_id: 1, template: schneider_pm5500}]\n"
	}
	p := filepath.Join(root, "config", "site.yaml")
	validate := func(y string) string {
		require.NoError(t, os.WriteFile(p, []byte(y), 0o600))
		var out, errOut bytes.Buffer
		require.Equal(t, 0, cmdValidate(p, &out, &errOut), "%s%s", out.String(), errOut.String())
		return out.String()
	}
	assert.NotContains(t, validate(site("ems", "ems")), "WARNING")
	assert.Contains(t, validate(site("other", "ems")), "WARNING: the collector writes to database localhost:5432/other")
	assert.Contains(t, validate(site("ems", "other")), `WARNING: database.user is "other"`)
}

// Scripts see the exit code of the command, not of cmdValidate.
func TestRunValidateExitCode3(t *testing.T) {
	text, err := os.ReadFile("../../config/site.dev.yaml")
	require.NoError(t, err)
	tpl, err := filepath.Abs("../../templates")
	require.NoError(t, err)
	y := strings.Replace(string(text), "host: localhost", "host: db.example.internal", 1)
	y = strings.Replace(y, "templates_dir: ../templates", "templates_dir: '"+filepath.ToSlash(tpl)+"'", 1)
	p := filepath.Join(t.TempDir(), "site.yaml")
	require.NoError(t, os.WriteFile(p, []byte(y), 0o600))
	var out, errOut bytes.Buffer
	assert.Equal(t, 3, run([]string{"validate", "-config", p}, &out, &errOut), "%s%s", out.String(), errOut.String())
}
