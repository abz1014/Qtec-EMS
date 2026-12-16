package mssqlschema

import "testing"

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
