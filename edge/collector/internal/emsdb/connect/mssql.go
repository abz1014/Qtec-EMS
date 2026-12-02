package connect

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"runtime"
	"strconv"
	"time"

	mssql "github.com/microsoft/go-mssqldb"
	"github.com/microsoft/go-mssqldb/msdsn"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/redact"
)

// MSSQL is the target connection pool.
type MSSQL struct {
	db       *sql.DB
	password string
	desc     string
}

// MSSQLConfig builds the go-mssqldb config programmatically. The URL passed
// to the driver parser carries no credentials; user and password are set on
// the struct afterwards. With auth=windows no user is set, which makes the
// driver use integrated security (SSPI on Windows).
func MSSQLConfig(t config.Target, password string) (msdsn.Config, error) {
	u := url.URL{Scheme: "sqlserver", Host: t.Host}
	if t.Port > 0 {
		u.Host = t.Host + ":" + strconv.Itoa(t.Port)
	}
	if t.Instance != "" {
		u.Path = "/" + t.Instance
	}
	q := url.Values{}
	q.Set("database", t.Name)
	q.Set("encrypt", strconv.FormatBool(t.Encrypt))
	q.Set("TrustServerCertificate", strconv.FormatBool(t.TrustServerCertificate))
	q.Set("app name", "emsdb")
	if t.ConnectTimeout > 0 {
		q.Set("connection timeout", strconv.Itoa(int(t.ConnectTimeout/time.Second)))
	}
	u.RawQuery = q.Encode()

	cfg, err := msdsn.Parse(u.String())
	if err != nil {
		return msdsn.Config{}, redact.Err(fmt.Errorf("target: invalid settings: %w", err), password)
	}
	switch t.Auth {
	case config.AuthWindows:
		if runtime.GOOS != "windows" {
			return msdsn.Config{}, errors.New("target: auth windows (integrated security) is supported on Windows only; use auth: sql")
		}
		cfg.User, cfg.Password = "", ""
	case config.AuthSQL:
		cfg.User, cfg.Password = t.User, password
	default:
		return msdsn.Config{}, fmt.Errorf("target: unknown auth %q", t.Auth)
	}
	return cfg, nil
}

// OpenMSSQL builds the pool. It does not connect; use Ping.
func OpenMSSQL(t config.Target, password string) (*MSSQL, error) {
	cfg, err := MSSQLConfig(t, password)
	if err != nil {
		return nil, err
	}
	db := sql.OpenDB(mssql.NewConnectorConfig(cfg))
	db.SetMaxOpenConns(4)
	db.SetMaxIdleConns(2)
	db.SetConnMaxLifetime(time.Hour)
	return &MSSQL{db: db, password: password,
		desc: fmt.Sprintf("mssql{%s/%s auth=%s}", t.Server(), t.Name, t.Auth)}, nil
}

// DB returns the underlying pool.
func (m *MSSQL) DB() *sql.DB { return m.db }

// Ping checks that the database is reachable.
func (m *MSSQL) Ping(ctx context.Context) error {
	if err := m.db.PingContext(ctx); err != nil {
		return redact.Err(fmt.Errorf("target: ping: %w", err), m.password)
	}
	return nil
}

// Scrub masks the password in err.
func (m *MSSQL) Scrub(err error) error { return redact.Err(err, m.password) }

// Close releases all connections.
func (m *MSSQL) Close() error { return m.db.Close() }

// String describes the connection without secrets.
func (m *MSSQL) String() string { return m.desc }
