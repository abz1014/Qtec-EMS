// Package mstest creates throwaway SQL Server databases (with the project
// migrations applied) for tests.
//
// Tests that call New or NewEmpty are skipped unless EMS_TEST_MSSQL_DSN is set, e.g.
//
//	sqlserver://sa:<password>@localhost:1433?database=master&encrypt=disable&TrustServerCertificate=true
//
// The login in that DSN needs the right to create and drop databases (sa in CI).
package mstest

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/mssql/migrate"
)

// EnvDSN is the environment variable holding the admin DSN.
const EnvDSN = "EMS_TEST_MSSQL_DSN"

// Env is a throwaway database.
type Env struct {
	// Name is the database name (ems_it_<hex>).
	Name string
	// Config targets the throwaway database with the admin login. It contains
	// the password: never log it (Config.String is redacted).
	Config migrate.Config
	// DB is a pool on the throwaway database, closed in cleanup.
	DB *sql.DB
}

// New creates a database ems_it_<hex>, applies every db/mssql/migrations/*.up.sql
// and drops the database in t.Cleanup. Skipped when EMS_TEST_MSSQL_DSN is unset.
func New(t testing.TB) *Env {
	t.Helper()
	e := NewEmpty(t)
	m, err := migrate.NewFromDir(e.DB, mustMigrationsDir(t))
	if err != nil {
		t.Fatalf("mstest: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	if _, err := m.Up(ctx); err != nil {
		t.Fatalf("mstest: apply migrations: %v", err)
	}
	return e
}

// NewEmpty creates an empty database (no migrations applied).
func NewEmpty(t testing.TB) *Env {
	t.Helper()
	dsn := os.Getenv(EnvDSN)
	if dsn == "" {
		t.Skipf("%s not set; skipping database test", EnvDSN)
	}
	admin, err := migrate.ParseDSN(dsn)
	if err != nil {
		t.Fatalf("mstest: %s: %v", EnvDSN, err)
	}
	b := make([]byte, 6)
	if _, err := rand.Read(b); err != nil {
		t.Fatalf("mstest: random name: %v", err)
	}
	name := "ems_it_" + hex.EncodeToString(b) // safe to splice into SQL

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	master, err := admin.WithDatabase("master").Open()
	if err != nil {
		t.Fatalf("mstest: open admin: %v", err)
	}
	defer func() { _ = master.Close() }()
	if _, err := master.ExecContext(ctx, "CREATE DATABASE ["+name+"]"); err != nil {
		t.Fatalf("mstest: create database: %v", err)
	}
	e := &Env{Name: name, Config: admin.WithDatabase(name)}
	t.Cleanup(func() { drop(t, admin, name) })

	e.DB, err = e.Config.Open()
	if err != nil {
		t.Fatalf("mstest: open database: %v", err)
	}
	t.Cleanup(func() { _ = e.DB.Close() })
	return e
}

// Open returns another pool on the same database (for tests that need a second session).
func (e *Env) Open(t testing.TB) *sql.DB {
	t.Helper()
	db, err := e.Config.Open()
	if err != nil {
		t.Fatalf("mstest: open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func drop(t testing.TB, admin migrate.Config, name string) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	master, err := admin.WithDatabase("master").Open()
	if err != nil {
		t.Logf("mstest: drop %s: open: %v", name, err)
		return
	}
	defer func() { _ = master.Close() }()
	stmt := fmt.Sprintf("IF DB_ID(N'%[1]s') IS NOT NULL BEGIN ALTER DATABASE [%[1]s] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [%[1]s]; END", name)
	if _, err := master.ExecContext(ctx, stmt); err != nil {
		t.Logf("mstest: drop %s: %v", name, err)
	}
}

func mustMigrationsDir(t testing.TB) string {
	t.Helper()
	dir, err := FindMigrationsDir()
	if err != nil {
		t.Fatalf("mstest: %v", err)
	}
	return dir
}

// FindMigrationsDir walks up from the working directory until it finds db/mssql/migrations.
func FindMigrationsDir() (string, error) {
	wd, err := os.Getwd()
	if err != nil {
		return "", err
	}
	dir := wd
	for {
		cand := filepath.Join(dir, "db", "mssql", "migrations")
		if st, err := os.Stat(cand); err == nil && st.IsDir() {
			return cand, nil
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", fmt.Errorf("db/mssql/migrations not found above %s", wd)
		}
		dir = parent
	}
}
