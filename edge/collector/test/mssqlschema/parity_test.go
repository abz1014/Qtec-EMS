package mssqlschema

import (
	"os"
	"strconv"
	"testing"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/mstest"
)

// Needs no database: the freeze rule of frozenParityDiff (OD-09).
func TestFrozenParityDiff(t *testing.T) {
	ms := map[string][]string{"a": {"x", "y"}}
	cases := []struct {
		name string
		pg   map[string][]string
		want int
	}{
		{"equal", map[string][]string{"a": {"y", "x"}}, 0},
		{"pg-only table allowed", map[string][]string{"a": {"x", "y"}, "b": {"z"}}, 0},
		{"pg-only column allowed", map[string][]string{"a": {"x", "y", "new"}}, 0},
		{"column missing in pg", map[string][]string{"a": {"x"}}, 1},
		{"table missing in pg", map[string][]string{"b": {"x"}}, 1},
	}
	for _, c := range cases {
		if got := frozenParityDiff("app", c.pg, ms); len(got) != c.want {
			t.Errorf("%s: got %d differences %v, want %d", c.name, len(got), got, c.want)
		}
	}
}

// Needs no database: the SQL Server migration folder must not grow past the frozen version (OD-09).
func TestMSSQLMigrationsFrozen(t *testing.T) {
	dir, err := mstest.FindMigrationsDir()
	if err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	highest := 0
	for _, e := range entries {
		name := e.Name()
		if len(name) < 4 {
			continue
		}
		n, err := strconv.Atoi(name[:4])
		if err != nil {
			continue
		}
		if n > highest {
			highest = n
		}
	}
	if highest == 0 {
		t.Fatalf("no migrations found in %s", dir)
	}
	if highest > FrozenMSSQLVersion {
		t.Errorf("db/mssql/migrations has version %04d, above the frozen %04d (OD-09): SQL Server is frozen; new schema goes in db/migrations only unless the owner reopens it", highest, FrozenMSSQLVersion)
	}
}
