package config

import (
	"fmt"
	"log/slog"
	"os"
	"strings"
)

const redacted = "[REDACTED]"

var utf8BOM = string([]byte{0xEF, 0xBB, 0xBF})

// ReadSecretFile reads a secret from path and trims surrounding whitespace.
// Errors name the file but never its contents.
func ReadSecretFile(path, field string) (string, error) {
	if path == "" {
		return "", fmt.Errorf("config: %s is not set", field)
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("config: reading %s: %w", field, err)
	}
	pw := strings.TrimSpace(strings.TrimPrefix(string(b), utf8BOM)) // PowerShell Out-File writes a BOM
	if pw == "" {
		return "", fmt.Errorf("config: %s %q is empty", field, path)
	}
	return pw, nil
}

// Password reads the source database password from password_file.
func (s Source) Password() (string, error) {
	return ReadSecretFile(s.PasswordFile, "source.password_file")
}

// Password reads the target password from password_file. With Windows
// authentication there is no password and it returns "".
func (t Target) Password() (string, error) {
	if t.Auth != AuthSQL {
		return "", nil
	}
	return ReadSecretFile(t.PasswordFile, "target.password_file")
}

// LogValue implements slog.LogValuer; no secret is ever included.
func (s Source) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("host", s.Host), slog.Int("port", s.Port), slog.String("name", s.Name),
		slog.String("user", s.User), slog.String("password", redacted),
		slog.String("password_file", s.PasswordFile), slog.String("sslmode", s.SSLMode),
	)
}

// String returns a redacted one-line description.
func (s Source) String() string {
	return fmt.Sprintf("postgres://%s:%s@%s:%d/%s?sslmode=%s (password_file=%s)",
		s.User, redacted, s.Host, s.Port, s.Name, s.SSLMode, s.PasswordFile)
}

// GoString implements fmt.GoStringer (%#v).
func (s Source) GoString() string { return "config.Source{" + s.String() + "}" }

// Server returns host, host\instance or host,port.
func (t Target) Server() string {
	switch {
	case t.Instance != "":
		return t.Host + `\` + t.Instance
	case t.Port != 0:
		return fmt.Sprintf("%s,%d", t.Host, t.Port)
	}
	return t.Host
}

// LogValue implements slog.LogValuer.
func (t Target) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("server", t.Server()), slog.String("name", t.Name), slog.String("auth", t.Auth),
		slog.String("user", t.User), slog.String("password", redacted),
		slog.String("password_file", t.PasswordFile), slog.Bool("encrypt", t.Encrypt),
		slog.Bool("trust_server_certificate", t.TrustServerCertificate),
	)
}

// String returns a redacted one-line description.
func (t Target) String() string {
	return fmt.Sprintf("sqlserver://%s:%s@%s/%s (auth=%s encrypt=%t trust_server_certificate=%t password_file=%s)",
		t.User, redacted, t.Server(), t.Name, t.Auth, t.Encrypt, t.TrustServerCertificate, t.PasswordFile)
}

// GoString implements fmt.GoStringer (%#v).
func (t Target) GoString() string { return "config.Target{" + t.String() + "}" }

// LogValue implements slog.LogValuer.
func (c *Config) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("path", c.Path), slog.Any("source", c.Source), slog.Any("target", c.Target),
		slog.String("health", c.Health.Listen), slog.Any("streams", c.EnabledStreams()),
	)
}

// String returns a redacted summary.
func (c *Config) String() string {
	if c == nil {
		return "<nil config>"
	}
	return fmt.Sprintf("config{path=%s source=%s target=%s}", c.Path, c.Source.String(), c.Target.String())
}

// GoString implements fmt.GoStringer (%#v).
func (c *Config) GoString() string { return c.String() }
