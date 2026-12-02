package migrate_test

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/mssql/migrate"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/mstest"
)

func ctx(t testing.TB) context.Context {
	c, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	t.Cleanup(cancel)
	return c
}

func newMigrator(t *testing.T, db *sql.DB) *migrate.Migrator {
	t.Helper()
	dir, err := mstest.FindMigrationsDir()
	if err != nil {
		t.Fatal(err)
	}
	m, err := migrate.NewFromDir(db, dir)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

// userObjects counts user objects other than the state table.
func userObjects(t *testing.T, db *sql.DB) int {
	t.Helper()
	var n int
	err := db.QueryRowContext(ctx(t), `SELECT
	  (SELECT COUNT(*) FROM sys.objects WHERE is_ms_shipped = 0 AND name <> 'schema_migrations' AND type IN ('U','V','P','FN','IF','TF','SO'))
	+ (SELECT COUNT(*) FROM sys.schemas WHERE name IN ('rpt','ops','sync'))
	+ (SELECT COUNT(*) FROM sys.database_principals WHERE type = 'R' AND name LIKE 'ems[_]%')`).Scan(&n)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func TestUpDownUpNoop(t *testing.T) {
	e := mstest.NewEmpty(t)
	m := newMigrator(t, e.DB)
	latest := m.Latest()

	n, err := m.Up(ctx(t))
	if err != nil || n == 0 {
		t.Fatalf("up: applied %d, err %v", n, err)
	}
	v, dirty, err := m.Version(ctx(t))
	if err != nil || v != latest || dirty {
		t.Fatalf("after up: version %d dirty %v err %v, want %d", v, dirty, err, latest)
	}
	if userObjects(t, e.DB) == 0 {
		t.Fatal("up created no objects")
	}

	down, err := m.Down(ctx(t))
	if err != nil || down != n {
		t.Fatalf("down: applied %d (want %d), err %v", down, n, err)
	}
	if v, _, _ := m.Version(ctx(t)); v != 0 {
		t.Fatalf("version after down = %d", v)
	}
	if left := userObjects(t, e.DB); left != 0 {
		t.Fatalf("down left %d objects behind", left)
	}

	if n2, err := m.Up(ctx(t)); err != nil || n2 != n {
		t.Fatalf("second up: applied %d err %v", n2, err)
	}
	before, _, _ := m.Version(ctx(t))
	if n3, err := m.Up(ctx(t)); err != nil || n3 != 0 {
		t.Fatalf("no-op up applied %d err %v", n3, err)
	}
	after, _, _ := m.Version(ctx(t))
	if before != after || after != latest {
		t.Fatalf("no-op up changed version %d -> %d (latest %d)", before, after, latest)
	}
}

func TestSchemaMigrationsVersionEqualsNewestFile(t *testing.T) {
	e := mstest.New(t)
	dir, _ := mstest.FindMigrationsDir()
	ups, err := filepath.Glob(filepath.Join(dir, "*.up.sql"))
	if err != nil || len(ups) == 0 {
		t.Fatalf("glob: %v %d", err, len(ups))
	}
	newest := filepath.Base(ups[len(ups)-1]) // lexical order == version order (zero padded)
	var ver int64
	var dirty bool
	var rows int
	if err := e.DB.QueryRowContext(ctx(t), `SELECT (SELECT COUNT(*) FROM dbo.schema_migrations), version, dirty FROM dbo.schema_migrations`).Scan(&rows, &ver, &dirty); err != nil {
		t.Fatal(err)
	}
	var want int64
	for _, c := range strings.SplitN(newest, "_", 2)[0] {
		want = want*10 + int64(c-'0')
	}
	if ver != want || dirty || rows != 1 {
		t.Fatalf("schema_migrations = (%d rows, version %d, dirty %v), want 1 row at %d clean (%s)", rows, ver, dirty, want, newest)
	}
	// golang-migrate layout: version bigint PK, dirty bit.
	var typ string
	if err := e.DB.QueryRowContext(ctx(t), `SELECT DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'schema_migrations' AND COLUMN_NAME = 'dirty'`).Scan(&typ); err != nil || typ != "bit" {
		t.Fatalf("dirty type = %q err %v", typ, err)
	}
}

func TestSteps(t *testing.T) {
	e := mstest.NewEmpty(t)
	m := newMigrator(t, e.DB)
	if n, err := m.Steps(ctx(t), 2); err != nil || n != 2 {
		t.Fatalf("steps 2: %d %v", n, err)
	}
	if v, _, _ := m.Version(ctx(t)); v != 2 {
		t.Fatalf("version = %d, want 2", v)
	}
	if n, err := m.Steps(ctx(t), -1); err != nil || n != 1 {
		t.Fatalf("steps -1: %d %v", n, err)
	}
	if v, _, _ := m.Version(ctx(t)); v != 1 {
		t.Fatalf("version = %d, want 1", v)
	}
}

func writeFiles(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestFailedFileRollsBackAndIsNotDirty(t *testing.T) {
	e := mstest.NewEmpty(t)
	dir := writeFiles(t, map[string]string{
		"0001_ok.up.sql":    "CREATE TABLE dbo.a (id int);\nGO\n",
		"0001_ok.down.sql":  "DROP TABLE dbo.a;\nGO\n",
		"0002_bad.up.sql":   "CREATE TABLE dbo.b (id int);\nGO\nCREATE TABLE dbo.b (id int);\nGO\n",
		"0002_bad.down.sql": "DROP TABLE IF EXISTS dbo.b;\nGO\n",
	})
	m, err := migrate.NewFromDir(e.DB, dir)
	if err != nil {
		t.Fatal(err)
	}
	n, err := m.Up(ctx(t))
	if err == nil || n != 1 {
		t.Fatalf("up: applied %d err %v, want 1 applied then an error", n, err)
	}
	v, dirty, _ := m.Version(ctx(t))
	if v != 1 || dirty {
		t.Fatalf("version %d dirty %v, want 1 clean", v, dirty)
	}
	var b int
	if err := e.DB.QueryRowContext(ctx(t), "SELECT COUNT(*) FROM sys.tables WHERE name = 'b'").Scan(&b); err != nil || b != 0 {
		t.Fatalf("table b exists after rollback (%d, %v)", b, err)
	}
}

func TestNoTransactionMarkerAndDirty(t *testing.T) {
	e := mstest.NewEmpty(t)
	dir := writeFiles(t, map[string]string{
		// ALTER DATABASE is not allowed inside a transaction.
		"0001_opt.up.sql":   "-- ems:no-transaction\nALTER DATABASE CURRENT SET ALLOW_SNAPSHOT_ISOLATION ON;\nGO\n",
		"0001_opt.down.sql": "-- ems:no-transaction\nALTER DATABASE CURRENT SET ALLOW_SNAPSHOT_ISOLATION OFF;\nGO\n",
		"0002_bad.up.sql":   "-- ems:no-transaction\nSELECT 1/0;\nGO\n",
		"0002_bad.down.sql": "SELECT 1;\nGO\n",
	})
	m, err := migrate.NewFromDir(e.DB, dir)
	if err != nil {
		t.Fatal(err)
	}
	n, err := m.Up(ctx(t))
	if err == nil || n != 1 {
		t.Fatalf("up: applied %d err %v", n, err)
	}
	v, dirty, _ := m.Version(ctx(t))
	if v != 2 || !dirty {
		t.Fatalf("version %d dirty %v, want 2 dirty after a failed no-transaction file", v, dirty)
	}
	if _, err := m.Up(ctx(t)); err == nil || !strings.Contains(err.Error(), "dirty") {
		t.Fatalf("a dirty database must be refused, got %v", err)
	}
	var on int
	if err := e.DB.QueryRowContext(ctx(t), "SELECT snapshot_isolation_state FROM sys.databases WHERE name = DB_NAME()").Scan(&on); err != nil || on != 1 {
		t.Fatalf("snapshot isolation state = %d (%v), want 1", on, err)
	}
}
