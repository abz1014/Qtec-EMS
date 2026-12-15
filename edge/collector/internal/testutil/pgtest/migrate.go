package pgtest

import (
	"context"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
)

// migrationFiles returns the db/migrations files with the given suffix
// (".up.sql" or ".down.sql") whose version is >= from, ascending by version.
func migrationFiles(t testing.TB, suffix string, from int) []string {
	t.Helper()
	dir, err := FindMigrationsDir()
	if err != nil {
		t.Fatalf("pgtest: %v", err)
	}
	files, err := filepath.Glob(filepath.Join(dir, "*"+suffix))
	if err != nil {
		t.Fatalf("pgtest: glob: %v", err)
	}
	var out []string
	for _, f := range files {
		prefix, _, _ := strings.Cut(filepath.Base(f), "_")
		v, err := strconv.Atoi(prefix)
		if err != nil {
			t.Fatalf("pgtest: migration %s: bad version prefix", filepath.Base(f))
		}
		if v >= from {
			out = append(out, f)
		}
	}
	sort.Strings(out)
	return out
}

func runFiles(ctx context.Context, t testing.TB, conn *pgx.Conn, files []string) {
	t.Helper()
	for _, f := range files {
		sql, err := os.ReadFile(f)
		if err != nil {
			t.Fatalf("pgtest: %v", err)
		}
		// Simple protocol (no arguments): multi-statement file, one implicit
		// transaction. The pause is appended to the same Exec so jobs that the
		// file schedules are unscheduled in the same transaction, before they
		// become visible to the scheduler.
		if _, err := conn.Exec(ctx, string(sql)+"\n;\n"+pauseSQL); err != nil {
			t.Fatalf("pgtest: apply %s: %v", filepath.Base(f), err)
		}
	}
	// Backstop: wait until no job worker is still running in this database.
	if len(files) > 0 {
		if err := pauseJobs(ctx, conn); err != nil {
			t.Fatalf("pgtest: pause jobs: %v", err)
		}
	}
}

// pauseSQL unschedules every user job and policy (ids >= 1000). It is a no-op
// when TimescaleDB (or its jobs view) is not installed, as at version 1 or
// after a down file that drops the extension.
const pauseSQL = `DO $$ BEGIN
  IF to_regclass('timescaledb_information.jobs') IS NOT NULL THEN
    PERFORM alter_job(job_id, scheduled => false)
      FROM timescaledb_information.jobs WHERE job_id >= 1000;
  END IF;
END $$;`

// DownFrom rolls back every migration with version >= version, highest first,
// so later migrations that depend on earlier objects never block the rollback.
// It does not touch schema_migrations. Every TimescaleDB job is left paused.
func DownFrom(ctx context.Context, t testing.TB, conn *pgx.Conn, version int) {
	t.Helper()
	files := migrationFiles(t, ".down.sql", version)
	for i, j := 0, len(files)-1; i < j; i, j = i+1, j-1 {
		files[i], files[j] = files[j], files[i]
	}
	runFiles(ctx, t, conn, files)
}

// UpFrom re-applies every migration with version >= version in ascending order.
// Policies the migrations re-create are unscheduled again after each file, so
// every TimescaleDB job is left paused.
func UpFrom(ctx context.Context, t testing.TB, conn *pgx.Conn, version int) {
	t.Helper()
	runFiles(ctx, t, conn, migrationFiles(t, ".up.sql", version))
}
