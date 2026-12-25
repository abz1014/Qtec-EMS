// Package store is the PostgreSQL/TimescaleDB access layer of the collector:
// config sync, idempotent batch writes and counter baselines.
//
// The password is only ever placed in the pgx ConnConfig, never in a DSN
// string, and every error leaving this package is scrubbed of it.
package pg

import (
	"context"
	"crypto/x509"
	"fmt"
	"log/slog"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
)

// Store wraps a pgx connection pool.
type Store struct {
	pool     *pgxpool.Pool
	password string
	desc     string
	log      *slog.Logger  // nil = slog.Default
	lastGood lastGoodState // markLastGood's failures: the skip and the warnings
}

// SetLogger sets where Sync reports held counters.
func (s *Store) SetLogger(l *slog.Logger) { s.log = l }

// New builds a Store for the configured database. It does not connect: the
// pool dials lazily, so the collector can start (and buffer) while the
// database is down. Use Ping to check reachability.
func New(ctx context.Context, db config.Database, password string) (*Store, error) {
	if db.SSLRootCert != "" {
		if err := checkCAFile(db.SSLRootCert); err != nil {
			return nil, err
		}
	}
	pc, err := pgxpool.ParseConfig(keywordDSN(db))
	if err != nil {
		return nil, scrub(fmt.Errorf("store: invalid database settings: %w", err), password)
	}
	pc.ConnConfig.Password = password
	if db.ConnectTimeout > 0 {
		pc.ConnConfig.ConnectTimeout = db.ConnectTimeout
	}
	pc.ConnConfig.Tracer = nil // no query tracing/logging: statements carry data
	pc.MaxConns = 4
	pc.MinConns = 0
	pc.MaxConnLifetime = time.Hour
	pc.HealthCheckPeriod = 30 * time.Second

	pool, err := pgxpool.NewWithConfig(ctx, pc)
	if err != nil {
		return nil, scrub(fmt.Errorf("store: create pool: %w", err), password)
	}
	return &Store{
		pool:     pool,
		password: password,
		desc:     fmt.Sprintf("store{%s@%s:%d/%s}", db.User, db.Host, db.Port, db.Name),
	}, nil
}

// checkCAFile gives a plain error when the configured CA file is missing,
// unreadable, or holds no PEM certificate (pgx alone reports this tersely).
func checkCAFile(path string) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("store: database.sslrootcert \"%s\" cannot be read: %w", path, err)
	}
	if !x509.NewCertPool().AppendCertsFromPEM(b) {
		return fmt.Errorf("store: database.sslrootcert \"%s\" holds no PEM certificate", path)
	}
	return nil
}

// keywordDSN builds a libpq keyword/value string WITHOUT the password.
func keywordDSN(db config.Database) string {
	parts := []string{}
	add := func(k, v string) {
		if v != "" {
			parts = append(parts, k+"="+quote(v))
		}
	}
	add("host", db.Host)
	if db.Port > 0 {
		add("port", strconv.Itoa(db.Port))
	}
	add("dbname", db.Name)
	add("user", db.User)
	add("sslmode", db.SSLMode)
	add("sslrootcert", db.SSLRootCert)
	return strings.Join(parts, " ")
}

func quote(v string) string {
	r := strings.NewReplacer(`\`, `\\`, `'`, `\'`)
	return "'" + r.Replace(v) + "'"
}

// String describes the store without any secret.
func (s *Store) String() string { return s.desc }

// GoString implements fmt.GoStringer so %#v does not dump the pool.
func (s *Store) GoString() string { return s.desc }

// Ping checks that the database is reachable.
func (s *Store) Ping(ctx context.Context) error {
	if err := s.pool.Ping(ctx); err != nil {
		return s.scrub(fmt.Errorf("store: ping: %w", err))
	}
	return nil
}

// Close releases all pool connections.
func (s *Store) Close() { s.pool.Close() }

func (s *Store) scrub(err error) error { return scrub(err, s.password) }

// scrub returns err unchanged unless its text contains the password, in which
// case it returns an error with the password masked.
func scrub(err error, password string) error {
	if err == nil || password == "" || !strings.Contains(err.Error(), password) {
		return err
	}
	return fmt.Errorf("%s", strings.ReplaceAll(err.Error(), password, "***"))
}

func init() {
	storage.Register(config.EnginePostgres, func(ctx context.Context, db config.Database, password string) (storage.Backend, error) {
		g, err := newGuard(ctx, db, password)
		if err != nil {
			return nil, err
		}
		return g, nil
	})
}

var _ storage.Backend = (*Store)(nil)
