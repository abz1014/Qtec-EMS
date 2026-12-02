// Package connect builds the PostgreSQL and SQL Server connections of emsdb.
// Passwords are only ever placed in driver config structs, never in a DSN
// string, and every error leaving this package is scrubbed of them.
package connect

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/redact"
)

// PG is the read-only source connection pool.
type PG struct {
	pool     *pgxpool.Pool
	password string
	desc     string
}

// OpenPG builds the pool. It does not connect (the pool dials lazily), so
// emsdb can start while PostgreSQL is down; use Ping to check. Sessions are
// forced read-only with default_transaction_read_only=on.
func OpenPG(ctx context.Context, src config.Source, password string) (*PG, error) {
	pc, err := pgxpool.ParseConfig(pgKeywordDSN(src))
	if err != nil {
		return nil, redact.Err(fmt.Errorf("source: invalid settings: %w", err), password)
	}
	pc.ConnConfig.Password = password
	if src.ConnectTimeout > 0 {
		pc.ConnConfig.ConnectTimeout = src.ConnectTimeout
	}
	if pc.ConnConfig.RuntimeParams == nil {
		pc.ConnConfig.RuntimeParams = map[string]string{}
	}
	pc.ConnConfig.RuntimeParams["default_transaction_read_only"] = "on"
	pc.ConnConfig.RuntimeParams["application_name"] = "emsdb"
	pc.ConnConfig.Tracer = nil // statements carry data: never traced or logged
	pc.MaxConns = 4
	pc.MinConns = 0
	pc.MaxConnLifetime = time.Hour
	pc.HealthCheckPeriod = 30 * time.Second

	pool, err := pgxpool.NewWithConfig(ctx, pc)
	if err != nil {
		return nil, redact.Err(fmt.Errorf("source: create pool: %w", err), password)
	}
	return &PG{pool: pool, password: password,
		desc: fmt.Sprintf("pg{%s@%s:%d/%s}", src.User, src.Host, src.Port, src.Name)}, nil
}

// pgKeywordDSN builds a libpq keyword/value string WITHOUT the password.
func pgKeywordDSN(s config.Source) string {
	var parts []string
	add := func(k, v string) {
		if v != "" {
			parts = append(parts, k+"="+pgQuote(v))
		}
	}
	add("host", s.Host)
	if s.Port > 0 {
		add("port", strconv.Itoa(s.Port))
	}
	add("dbname", s.Name)
	add("user", s.User)
	add("sslmode", s.SSLMode)
	return strings.Join(parts, " ")
}

func pgQuote(v string) string {
	r := strings.NewReplacer(`\`, `\`, `'`, `\'`)
	return "'" + r.Replace(v) + "'"
}

// Pool returns the underlying pool.
func (p *PG) Pool() *pgxpool.Pool { return p.pool }

// Ping checks that the database is reachable.
func (p *PG) Ping(ctx context.Context) error {
	if err := p.pool.Ping(ctx); err != nil {
		return redact.Err(fmt.Errorf("source: ping: %w", err), p.password)
	}
	return nil
}

// Scrub masks the password in err.
func (p *PG) Scrub(err error) error { return redact.Err(err, p.password) }

// Close releases all connections.
func (p *PG) Close() { p.pool.Close() }

// String describes the connection without secrets.
func (p *PG) String() string { return p.desc }
