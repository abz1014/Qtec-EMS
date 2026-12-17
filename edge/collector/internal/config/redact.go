package config

import (
	"fmt"
	"log/slog"
	"os"
	"strings"
)

const redacted = "[REDACTED]"

// Password returns the database password from password_file (if set) or from
// the environment variable named by password_env. Surrounding whitespace is
// trimmed. The value is never stored in the config and must not be logged.
func (d Database) Password() (string, error) {
	if d.PasswordFile != "" {
		b, err := os.ReadFile(d.PasswordFile)
		if err != nil {
			return "", fmt.Errorf("config: reading database.password_file: %w", err)
		}
		pw := strings.TrimSpace(string(b))
		if pw == "" {
			return "", fmt.Errorf("config: database.password_file %q is empty", d.PasswordFile)
		}
		return pw, nil
	}
	if d.PasswordEnv == "" {
		return "", fmt.Errorf("config: neither database.password_env nor database.password_file is set")
	}
	pw := strings.TrimSpace(os.Getenv(d.PasswordEnv))
	if pw == "" {
		return "", fmt.Errorf("config: environment variable %s (database.password_env) is not set or empty", d.PasswordEnv)
	}
	return pw, nil
}

// LogValue implements slog.LogValuer. The password source is named but the
// password itself is never included.
func (d Database) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("host", d.Host),
		slog.Int("port", d.Port),
		slog.String("name", d.Name),
		slog.String("user", d.User),
		slog.String("password", redacted),
		slog.String("password_env", d.PasswordEnv),
		slog.String("password_file", d.PasswordFile),
		slog.String("sslmode", d.SSLMode),
		slog.String("sslrootcert", d.SSLRootCert),
	)
}

// String returns a redacted one-line description.
func (d Database) String() string {
	return fmt.Sprintf("postgres://%s:%s@%s:%d/%s?sslmode=%s (password_env=%s password_file=%s)",
		d.User, redacted, d.Host, d.Port, d.Name, d.SSLMode, d.PasswordEnv, d.PasswordFile)
}

// GoString implements fmt.GoStringer (%#v) with the same redaction.
func (d Database) GoString() string { return "config.Database{" + d.String() + "}" }

// LogValue implements slog.LogValuer.
func (c *Config) LogValue() slog.Value {
	devs := make([]string, 0, len(c.Devices))
	for _, d := range c.Devices {
		devs = append(devs, d.ID)
	}
	return slog.GroupValue(
		slog.String("path", c.Path),
		slog.String("site", c.Site.ID),
		slog.Any("database", c.Database),
		slog.Int("connections", len(c.Connections)),
		slog.Any("devices", devs),
	)
}

// String returns a redacted summary.
func (c *Config) String() string {
	if c == nil {
		return "<nil config>"
	}
	return fmt.Sprintf("config{path=%s site=%s db=%s connections=%d devices=%d}",
		c.Path, c.Site.ID, c.Database.String(), len(c.Connections), len(c.Devices))
}

// GoString implements fmt.GoStringer (%#v).
func (c *Config) GoString() string { return c.String() }

// Database engine names for Database.Engine.
const (
	EnginePostgres  = "postgres"
	EngineSQLServer = "sqlserver"
)

// EngineName returns the storage engine, defaulting to postgres.
func (d Database) EngineName() string {
	if d.Engine == "" {
		return EnginePostgres
	}
	return d.Engine
}
