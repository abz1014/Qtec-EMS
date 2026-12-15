// Package pgtest creates throwaway PostgreSQL databases (with TimescaleDB and
// the project migrations applied) for tests.
//
// Tests that call New are skipped unless EMS_TEST_DSN is set, e.g.
//
//	postgres://postgres:postgres@localhost:5432/postgres?sslmode=disable
//
// The role in that DSN needs CREATEDB and the right to create the timescaledb
// extension (a superuser in CI).
package pgtest

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

// EnvDSN is the environment variable holding the admin DSN.
const EnvDSN = "EMS_TEST_DSN"

// New creates a fresh database named ems_it_<random hex>, installs the
// timescaledb extension, applies every db/migrations/*.up.sql in ascending
// order and returns a DSN for it. The database is dropped in t.Cleanup.
// The test is skipped when EMS_TEST_DSN is unset.
//
// All TimescaleDB background jobs are paused (see NewWithJobs to keep them),
// so continuous-aggregate and retention policies cannot race with the test.
func New(t testing.TB) (dsn string) {
	t.Helper()
	return create(t, true)
}

// NewWithJobs is New but leaves the TimescaleDB background jobs scheduled, for
// tests that exercise the policies themselves.
func NewWithJobs(t testing.TB) (dsn string) {
	t.Helper()
	return create(t, false)
}

func create(t testing.TB, pause bool) (dsn string) {
	t.Helper()
	adminDSN := os.Getenv(EnvDSN)
	if adminDSN == "" {
		t.Skipf("%s not set; skipping database test", EnvDSN)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	admin, err := pgx.Connect(ctx, adminDSN)
	if err != nil {
		t.Fatalf("pgtest: connect admin: %v", err)
	}
	defer func() { _ = admin.Close(context.Background()) }()

	name, err := randomName()
	if err != nil {
		t.Fatalf("pgtest: random name: %v", err)
	}
	// name is "ems_it_" + hex, so it is safe to splice into SQL.
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		t.Fatalf("pgtest: create database: %v", err)
	}
	t.Cleanup(func() { drop(t, adminDSN, name) })

	dsn, err = WithDatabase(adminDSN, name)
	if err != nil {
		t.Fatalf("pgtest: build dsn: %v", err)
	}
	if err := migrate(ctx, dsn, pause); err != nil {
		t.Fatalf("pgtest: migrate: %v", err)
	}
	return dsn
}

func randomName() (string, error) {
	b := make([]byte, 6)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return "ems_it_" + hex.EncodeToString(b), nil
}

// WithDatabase returns dsn with its database name replaced by dbname. It
// supports URL-style DSNs and keyword/value DSNs.
func WithDatabase(dsn, dbname string) (string, error) {
	if _, err := pgx.ParseConfig(dsn); err != nil {
		return "", fmt.Errorf("parse dsn: %w", err)
	}
	if strings.HasPrefix(dsn, "postgres://") || strings.HasPrefix(dsn, "postgresql://") {
		u, err := url.Parse(dsn)
		if err != nil {
			return "", fmt.Errorf("parse dsn url: %w", err)
		}
		u.Path = "/" + dbname
		u.RawPath = ""
		return u.String(), nil
	}
	// Keyword/value form: a later dbname overrides an earlier one.
	return dsn + " dbname=" + dbname, nil
}

func migrate(ctx context.Context, dsn string, pause bool) error {
	dir, err := FindMigrationsDir()
	if err != nil {
		return err
	}
	files, err := filepath.Glob(filepath.Join(dir, "*.up.sql"))
	if err != nil {
		return err
	}
	sort.Strings(files)
	if len(files) == 0 {
		return fmt.Errorf("no *.up.sql files in %s", dir)
	}
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		return fmt.Errorf("connect new database: %w", err)
	}
	defer func() { _ = conn.Close(context.Background()) }()
	// The extension must be the first thing created in a fresh session.
	if _, err := conn.Exec(ctx, "CREATE EXTENSION IF NOT EXISTS timescaledb"); err != nil {
		return fmt.Errorf("create extension timescaledb: %w", err)
	}
	for _, f := range files {
		sql, err := os.ReadFile(f)
		if err != nil {
			return err
		}
		// No arguments: simple protocol, so a multi-statement file is allowed
		// and runs as one implicit transaction.
		if _, err := conn.Exec(ctx, string(sql)); err != nil {
			return fmt.Errorf("apply %s: %w", filepath.Base(f), err)
		}
	}
	if err := recordVersion(ctx, conn, files[len(files)-1]); err != nil {
		return err
	}
	if pause {
		return pauseJobs(ctx, conn)
	}
	return nil
}

// pauseJobs unschedules every TimescaleDB job (user jobs and policies have ids
// >= 1000) and waits until no background worker other than the scheduler is
// still running, so a job that had already started cannot race with the test.
func pauseJobs(ctx context.Context, conn *pgx.Conn) error {
	var have bool
	if err := conn.QueryRow(ctx, `SELECT to_regclass('timescaledb_information.jobs') IS NOT NULL`).Scan(&have); err != nil {
		return fmt.Errorf("pause jobs: %w", err)
	}
	if !have {
		return nil
	}
	if _, err := conn.Exec(ctx, `SELECT alter_job(job_id, scheduled => false)
		FROM timescaledb_information.jobs WHERE job_id >= 1000`); err != nil {
		return fmt.Errorf("pause jobs: %w", err)
	}
	deadline := time.Now().Add(30 * time.Second)
	idle := 0
	for {
		var n int
		err := conn.QueryRow(ctx, jobWorkersSQL).Scan(&n)
		if err != nil {
			return fmt.Errorf("wait for jobs: %w", err)
		}
		if n == 0 {
			// Three idle checks in a row: the scheduler may still be launching
			// a job it read just before the pause committed.
			if idle++; idle >= 3 {
				return nil
			}
		} else {
			idle = 0
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("timescaledb background workers still active after 30s (%d)", n)
		}
		time.Sleep(200 * time.Millisecond)
	}
}

// jobWorkersSQL counts TimescaleDB job workers running in the current
// database. A job worker is named after its job with the id in brackets, e.g.
// "Refresh Continuous Aggregate Policy [1000]"; the scheduler is not counted.
const jobWorkersSQL = `SELECT count(*) FROM pg_stat_activity
	WHERE datname = current_database() AND pid <> pg_backend_pid()
	AND (application_name ~ '\[[0-9]+\]$' OR backend_type ~ '\[[0-9]+\]$'
	  OR (backend_type ILIKE '%background worker%' AND application_name NOT ILIKE '%scheduler%'))`

// recordVersion writes golang-migrate's schema_migrations state (single row)
// at the version of last, so test databases look like migrated ones.
func recordVersion(ctx context.Context, conn *pgx.Conn, last string) error {
	prefix, _, _ := strings.Cut(filepath.Base(last), "_")
	ver, err := strconv.ParseInt(prefix, 10, 64)
	if err != nil {
		return fmt.Errorf("migration %s: version prefix: %w", filepath.Base(last), err)
	}
	if _, err := conn.Exec(ctx, "CREATE TABLE IF NOT EXISTS schema_migrations (version bigint NOT NULL PRIMARY KEY, dirty boolean NOT NULL)"); err != nil {
		return fmt.Errorf("create schema_migrations: %w", err)
	}
	if _, err := conn.Exec(ctx, "DELETE FROM schema_migrations"); err != nil {
		return fmt.Errorf("reset schema_migrations: %w", err)
	}
	if _, err := conn.Exec(ctx, "INSERT INTO schema_migrations (version, dirty) VALUES ($1, false)", ver); err != nil {
		return fmt.Errorf("record schema_migrations: %w", err)
	}
	return nil
}

// FindMigrationsDir walks up from the working directory until it finds a
// db/migrations directory.
func FindMigrationsDir() (string, error) {
	wd, err := os.Getwd()
	if err != nil {
		return "", err
	}
	dir := wd
	for {
		cand := filepath.Join(dir, "db", "migrations")
		if st, err := os.Stat(cand); err == nil && st.IsDir() {
			return cand, nil
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", fmt.Errorf("db/migrations not found above %s", wd)
		}
		dir = parent
	}
}

func drop(t testing.TB, adminDSN, name string) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	admin, err := pgx.Connect(ctx, adminDSN)
	if err != nil {
		t.Errorf("pgtest: cleanup connect: %v", err)
		return
	}
	defer func() { _ = admin.Close(context.Background()) }()
	_, _ = admin.Exec(ctx,
		"SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", name)
	if _, err := admin.Exec(ctx, "DROP DATABASE IF EXISTS "+name+" WITH (FORCE)"); err != nil {
		t.Errorf("pgtest: drop database %s: %v", name, err)
	}
}
