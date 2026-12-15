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
		// Simple protocol (no arguments): multi-statement file, one implicit transaction.
		if _, err := conn.Exec(ctx, string(sql)); err != nil {
			t.Fatalf("pgtest: apply %s: %v", filepath.Base(f), err)
		}
		// Re-creating a continuous-aggregate or retention policy schedules a
		// background job that starts at once. Left running, a refresh would
		// race with the GRANTs in later migration files ("tuple concurrently
		// updated"). Pause every job before the next file is applied, as
		// migrate does for a fresh database.
		if err := pauseJobs(ctx, conn); err != nil {
			t.Fatalf("pgtest: after %s: %v", filepath.Base(f), err)
		}
	}
}

// DownFrom rolls back every migration with version >= version, highest first,
// so later migrations that depend on earlier objects never block the rollback.
// It does not touch schema_migrations.
func DownFrom(ctx context.Context, t testing.TB, conn *pgx.Conn, version int) {
	t.Helper()
	files := migrationFiles(t, ".down.sql", version)
	for i, j := 0, len(files)-1; i < j; i, j = i+1, j-1 {
		files[i], files[j] = files[j], files[i]
	}
	runFiles(ctx, t, conn, files)
}

// UpFrom re-applies every migration with version >= version in ascending order.
func UpFrom(ctx context.Context, t testing.TB, conn *pgx.Conn, version int) {
	t.Helper()
	runFiles(ctx, t, conn, migrationFiles(t, ".up.sql", version))
}
