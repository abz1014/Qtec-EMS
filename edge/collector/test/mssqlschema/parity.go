package mssqlschema

import (
	"fmt"
	"sort"
)

// FrozenMSSQLVersion is the last SQL Server migration (db/mssql/migrations). SQL Server is frozen here
// (owner decision OD-09, 2026-12-14): new PostgreSQL migrations do not need a SQL Server twin.
const FrozenMSSQLVersion = 15

// frozenParityDiff compares table and column names of the two engines under the freeze rule: every SQL
// Server table and column must exist in PostgreSQL with the same name (a rename or removal on the
// PostgreSQL side is caught), while PostgreSQL may have extra tables and columns that have no SQL
// Server counterpart. `where` names the schema in the messages. An empty result means parity holds.
func frozenParityDiff(where string, pg, ms map[string][]string) []string {
	var out []string
	tables := make([]string, 0, len(ms))
	for tn := range ms {
		tables = append(tables, tn)
	}
	sort.Strings(tables)
	for _, tn := range tables {
		have := map[string]bool{}
		for _, c := range pg[tn] {
			have[c] = true
		}
		if len(pg[tn]) == 0 {
			out = append(out, fmt.Sprintf("%s.%s: exists in SQL Server but not in PostgreSQL", where, tn))
			continue
		}
		for _, c := range ms[tn] {
			if !have[c] {
				out = append(out, fmt.Sprintf("%s.%s.%s: exists in SQL Server but not in PostgreSQL", where, tn, c))
			}
		}
	}
	return out
}
