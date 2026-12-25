package config

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// installed makes <root>\config\api.env and the password file, and returns a
// config that matches that install.
func installed(t *testing.T, apiEnv string) (*Config, string) {
	t.Helper()
	root := t.TempDir()
	for _, d := range []string{"config", "secrets"} {
		require.NoError(t, os.Mkdir(filepath.Join(root, d), 0o700))
	}
	pw := filepath.Join(root, "secrets", "db-password.txt")
	require.NoError(t, os.WriteFile(pw, []byte("x"), 0o600))
	if apiEnv != "" {
		require.NoError(t, os.WriteFile(filepath.Join(root, "config", "api.env"), []byte(apiEnv), 0o600))
	}
	return &Config{
		Dir:          filepath.Join(root, "config"),
		TemplatesDir: filepath.Join(root, "templates"),
		Buffer:       Buffer{Path: filepath.Join(root, "data", "buffer.db")},
		Logging:      Logging{File: filepath.Join(root, "logs", "collector.log")},
		Database:     Database{Host: "localhost", Port: 5432, Name: "ems", User: "ems", PasswordFile: pw},
	}, root
}

const apiEnv = "# c\nAPI_PORT=3000\nDATABASE_URL=postgres://ems@127.0.0.1:5432/ems\n"

func TestCheckInstall(t *testing.T) {
	env := func(dsn string) string { return "DATABASE_URL=" + dsn + "\n" }
	for name, c := range map[string]struct {
		env    string
		change func(c *Config, root string)
		want   string // "" = no warning; otherwise exactly one that holds it
	}{
		"matching":         {env: apiEnv},
		"no api.env":       {env: "", change: func(c *Config, _ string) { c.Database.Name = "other" }},
		"host":             {env: env("postgres://ems@db.example.internal:5432/ems"), want: "writes to database localhost:5432/ems"},
		"host case":        {env: env("postgres://ems@DB.Example.Internal:5432/ems"), change: func(c *Config, _ string) { c.Database.Host = "db.example.internal" }},
		"port":             {env: env("postgres://ems@localhost:5433/ems"), want: "localhost:5433/ems"},
		"default port":     {env: env("postgres://ems@localhost/ems")},
		"default port off": {env: env("postgres://ems@localhost/ems"), change: func(c *Config, _ string) { c.Database.Port = 5433 }, want: "localhost:5432/ems"},
		"name":             {env: apiEnv, change: func(c *Config, _ string) { c.Database.Name = "other" }, want: "localhost:5432/other"},
		"user":             {env: apiEnv, change: func(c *Config, _ string) { c.Database.User = "someone" }, want: `database.user is "someone"`},
		"no user in URL":   {env: env("postgres://localhost:5432/ems"), want: "no usable DATABASE_URL"},
		"templates":        {env: apiEnv, change: func(c *Config, root string) { c.TemplatesDir = filepath.Join(root, "x") }, want: "templates_dir"},
		"buffer":           {env: apiEnv, change: func(c *Config, root string) { c.Buffer.Path = filepath.Join(root, "buffer.db") }, want: "buffer.path"},
		"logs":             {env: apiEnv, change: func(c *Config, root string) { c.Logging.File = filepath.Join(root, "c.log") }, want: "logging.file"},
		"secrets": {env: apiEnv, change: func(c *Config, root string) {
			p := filepath.Join(root, "db.pass")
			require.NoError(t, os.WriteFile(p, []byte("x"), 0o600))
			c.Database.PasswordFile = p
		}, want: "database.password_file is"},
		"password file missing": {env: apiEnv, change: func(c *Config, _ string) {
			require.NoError(t, os.Remove(c.Database.PasswordFile))
		}, want: "does not exist"},
		"no password file": {env: apiEnv, change: func(c *Config, _ string) { c.Database.PasswordFile = "" }, want: "database.password_file is not set"},
		"no DATABASE_URL":  {env: "API_PORT=3000\n", want: "no usable DATABASE_URL"},
		"bad DATABASE_URL": {env: env("postgres://%zz"), want: "no usable DATABASE_URL"},
		"api.env unreadable": {env: "", change: func(c *Config, _ string) {
			require.NoError(t, os.Mkdir(filepath.Join(c.Dir, "api.env"), 0o700))
		}, want: "cannot be read"},
	} {
		cfg, root := installed(t, c.env)
		if c.change != nil {
			c.change(cfg, root)
		}
		w := cfg.CheckInstall()
		if c.want == "" {
			assert.Empty(t, w, name)
			continue
		}
		require.Len(t, w, 1, "%s: %v", name, w)
		assert.Contains(t, w[0], c.want, name)
	}
}

// Windows paths ignore letter case, and are shown with single backslashes.
func TestCheckInstallPaths(t *testing.T) {
	cfg, _ := installed(t, apiEnv)
	cfg.TemplatesDir = strings.ToUpper(cfg.TemplatesDir)
	cfg.Buffer.Path = strings.ToUpper(cfg.Buffer.Path)
	cfg.Logging.File = strings.ToUpper(cfg.Logging.File)
	if runtime.GOOS == "windows" {
		assert.Empty(t, cfg.CheckInstall())
	} else {
		assert.Len(t, cfg.CheckInstall(), 3)
	}
	cfg, root := installed(t, apiEnv)
	cfg.TemplatesDir = filepath.Join(root, "x")
	w := cfg.CheckInstall()
	require.Len(t, w, 1)
	assert.Contains(t, w[0], `"`+cfg.TemplatesDir+`"`)
}

// A password with "/" or "#" splits the URL in the wrong place: nothing taken
// from it may be printed.
func TestCheckInstallNeverPrintsAPassword(t *testing.T) {
	for _, pw := range []string{"4321/zz", "4321#zz", "4321?zz", "ab@zz9#4321", "ab@zz9/4321"} {
		cfg, _ := installed(t, "DATABASE_URL=postgres://ems:"+pw+"@localhost:5432/ems\n")
		w := cfg.CheckInstall()
		require.Len(t, w, 1, "%s: %v", pw, w)
		assert.Contains(t, w[0], "no usable DATABASE_URL", pw)
		assert.NotContains(t, w[0], "4321", pw)
		assert.NotContains(t, w[0], "zz", pw)
	}
}
