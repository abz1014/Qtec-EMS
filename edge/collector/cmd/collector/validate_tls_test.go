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
		"same PC unchanged":   {"localhost", "sslmode: disable", 0, ""},
		"same PC prefer":      {"127.0.0.1", "sslmode: prefer", 0, ""},
		"remote prefer":       {"db.example.internal", "sslmode: prefer", 1, "must be verify-full"},
		"remote good":         {"db.example.internal", full(good), 0, ""},
		"remote expires soon": {"db.example.internal", full(soon), 0, "expires soon"},
		"remote expired":      {"db.example.internal", full(old), 1, "expired on"},
		"remote missing":      {"db.example.internal", full(filepath.Join(dir, "nope.pem")), 1, "is missing"},
		"same PC missing":     {"localhost", full(filepath.Join(dir, "nope.pem")), 1, "is missing"},
	} {
		y := strings.Replace(text, "host: localhost", "host: "+c.host, 1)
		y = strings.Replace(y, "sslmode: disable", c.ssl, 1)
		p := filepath.Join(t.TempDir(), "site.yaml")
		require.NoError(t, os.WriteFile(p, []byte(y), 0o600))
		var out, errOut bytes.Buffer
		assert.Equal(t, c.code, cmdValidate(p, &out, &errOut), "%s: %s%s", name, out.String(), errOut.String())
		assert.Contains(t, out.String()+errOut.String(), c.want, name)
		if c.want == "" {
			assert.NotContains(t, out.String()+errOut.String(), "sslrootcert", name)
			assert.Empty(t, errOut.String(), name)
		}
	}
}
