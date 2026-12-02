// Package mssqlsync tests migration 0006_sync (schema sync, grants, rpt.data_freshness)
// against a real SQL Server. Tests need EMS_TEST_MSSQL_DSN and skip without it.
//
// The ems_it_* databases have no bootstrap users, so every test that checks permissions creates
// its own login and database user, puts the user in ems_sync_role or ems_report_role and connects
// as that login. Procedures are called through T-SQL batches that declare the table types, which
// also proves the role may use the types (EXECUTE on TYPE).
package mssqlsync

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"fmt"
	"strconv"
	"strings"
	"testing"
	"time"

	mssql "github.com/microsoft/go-mssqldb"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/mssql/migrate"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/mstest"
)

func ctx(t testing.TB) context.Context {
	c, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	t.Cleanup(cancel)
	return c
}

func exec(t testing.TB, db *sql.DB, q string, args ...any) {
	t.Helper()
	if _, err := db.ExecContext(ctx(t), q, args...); err != nil {
		t.Fatalf("exec %q: %v", q, err)
	}
}

// mustFail asserts the statement fails with a message containing want.
func mustFail(t testing.TB, db *sql.DB, want, q string, args ...any) {
	t.Helper()
	_, err := db.ExecContext(ctx(t), q, args...)
	if err == nil {
		t.Fatalf("expected failure (%s) but %q succeeded", want, q)
	}
	if !strings.Contains(err.Error(), want) {
		t.Fatalf("%q failed with %v, want it to mention %q", q, err, want)
	}
}

func scalar[T any](t testing.TB, db *sql.DB, q string, args ...any) T {
	t.Helper()
	var v T
	if err := db.QueryRowContext(ctx(t), q, args...).Scan(&v); err != nil {
		t.Fatalf("query %q: %v", q, err)
	}
	return v
}

func fmtVal(v any) string {
	switch x := v.(type) {
	case nil:
		return "NULL"
	case []byte:
		return string(x)
	case time.Time:
		return x.UTC().Format("2006-01-02T15:04:05.000000")
	case float64:
		return strconv.FormatFloat(x, 'g', -1, 64)
	default:
		return fmt.Sprint(x)
	}
}

// rowsOf runs a query and renders every row as "col|col|...".
func rowsOf(t testing.TB, db *sql.DB, q string) []string {
	t.Helper()
	rows, err := db.QueryContext(ctx(t), q)
	if err != nil {
		t.Fatalf("query %q: %v", q, err)
	}
	defer func() { _ = rows.Close() }()
	cols, err := rows.Columns()
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			t.Fatal(err)
		}
		parts := make([]string, len(cols))
		for i, v := range vals {
			parts[i] = fmtVal(v)
		}
		out = append(out, strings.Join(parts, "|"))
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

func wantRows(t testing.TB, got []string, want ...string) {
	t.Helper()
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("rows differ\n got:\n  %s\nwant:\n  %s", strings.Join(got, "\n  "), strings.Join(want, "\n  "))
	}
}

func randHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

// loginAs creates a login and a user in the test database, adds the user to role and returns a
// pool that connects as that login.
func loginAs(t *testing.T, e *mstest.Env, role string) *sql.DB {
	t.Helper()
	name := "t_" + randHex(6)
	pw := "Aa1!" + randHex(12)
	admin := e.Config.WithDatabase("master")
	master, err := admin.Open()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = master.Close() }()
	exec(t, master, fmt.Sprintf("CREATE LOGIN [%s] WITH PASSWORD = N'%s', CHECK_POLICY = OFF, DEFAULT_DATABASE = [%s]", name, pw, e.Name))
	// Registered before the pool, so it runs after the pool is closed (cleanups are LIFO) and
	// before mstest drops the database.
	t.Cleanup(func() {
		m, err := admin.Open()
		if err != nil {
			return
		}
		defer func() { _ = m.Close() }()
		c, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		_, _ = m.ExecContext(c, fmt.Sprintf("DECLARE @k nvarchar(max) = N''; SELECT @k += N'KILL ' + CAST(session_id AS nvarchar(10)) + N';' FROM sys.dm_exec_sessions WHERE login_name = N'%s'; EXEC (@k);", name))
		if _, err := m.ExecContext(c, fmt.Sprintf("DROP LOGIN [%s]", name)); err != nil {
			t.Logf("drop login %s: %v", name, err)
		}
	})
	exec(t, e.DB, fmt.Sprintf("CREATE USER [%s] FOR LOGIN [%s]; ALTER ROLE [%s] ADD MEMBER [%s];", name, name, role, name))

	cfg := e.Config
	cfg.User = name
	cfg.Password = pw
	db, err := cfg.Open()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := db.PingContext(ctx(t)); err != nil {
		t.Fatalf("login %s cannot connect: %v", name, err)
	}
	return db
}

// seed inserts site s1, device mtr-10 and tags 1 (analog p_total) and 2 (counter e_imp, Wh).
func seed(t testing.TB, db *sql.DB) {
	t.Helper()
	exec(t, db, `INSERT INTO dbo.site (id, name) VALUES ('s1', N'Site 1')`)
	exec(t, db, `INSERT INTO dbo.device (id, site_id, name, template, unit_id, connection) VALUES ('mtr-10', 's1', N'Meter 10', 'pm5500', 10, N'tcp')`)
	exec(t, db, `INSERT INTO dbo.tag (device_id, [key], unit, is_counter) VALUES ('mtr-10', 'p_total', 'kW', 0), ('mtr-10', 'e_imp', 'Wh', 1)`)
}

type fixture struct {
	e     *mstest.Env
	admin *sql.DB
	sync  *sql.DB
}

func newFixture(t *testing.T) fixture {
	t.Helper()
	e := mstest.New(t)
	seed(t, e.DB)
	return fixture{e: e, admin: e.DB, sync: loginAs(t, e, "ems_sync_role")}
}

// tvp declares @name of type sync.tt_<typ> and fills it with the row literals.
func tvp(typ, name string, rows ...string) string {
	s := fmt.Sprintf("DECLARE @%s sync.tt_%s; ", name, typ)
	if len(rows) > 0 {
		s += fmt.Sprintf("INSERT @%s VALUES %s; ", name, strings.Join(rows, ", "))
	}
	return s
}

// stateOf renders the sync_state row of a stream as "watermark|cursor|last_error" (NULL = ~).
func stateOf(t testing.TB, db *sql.DB, stream string) string {
	t.Helper()
	return scalar[string](t, db, `SELECT ISNULL((SELECT ISNULL(CONVERT(varchar(19), watermark, 126), '~') + '|' + ISNULL([cursor], '~') + '|' + ISNULL(last_error, '~')
	  FROM sync.sync_state WHERE stream = @p1), 'none')`, stream)
}

func count(t testing.TB, db *sql.DB, table string) int {
	t.Helper()
	return scalar[int](t, db, "SELECT COUNT(*) FROM "+table)
}

const (
	ts0 = "2026-03-01T10:00:00"
	ts1 = "2026-03-01T10:01:00"
	ts2 = "2026-03-01T10:02:00"
)

func sm1(bucket string, tag int, avg, min, max string, good, total, q int) string {
	return fmt.Sprintf("('%s', %d, %s, %s, %s, %d, %d, %d)", bucket, tag, avg, min, max, good, total, q)
}

func TestRolesAndOwnershipChaining(t *testing.T) {
	f := newFixture(t)
	report := loginAs(t, f.e, "ems_report_role")

	// The sync login runs procedures that write tables it cannot touch directly.
	got := scalar[int](t, f.sync, "SET NOCOUNT ON; "+tvp("sample_1m", "r", sm1(ts0, 1, "1.5", "1", "2", 3, 3, 0), sm1(ts1, 1, "NULL", "NULL", "NULL", 0, 2, 2))+
		"EXEC sync.append_sample_1m @rows = @r, @stream = N'sample_1m', @watermark = '2026-03-01T10:02:00', @cursor = N'c';")
	if got != 2 {
		t.Fatalf("inserted = %d, want 2", got)
	}
	if n := count(t, f.admin, "dbo.sample_1m"); n != 2 {
		t.Fatalf("rows = %d", n)
	}
	if rows := rowsOf(t, f.sync, "EXEC sync.get_state @stream = N'sample_1m'"); len(rows) != 1 {
		t.Fatalf("get_state rows = %v", rows)
	}

	// ... but direct table access is denied (no table permissions at all).
	for _, q := range []string{
		`INSERT INTO dbo.sample_1m (bucket, tag_id, n_good, n_total, quality) VALUES ('2026-03-01T11:00:00', 1, 0, 1, 2)`,
		`SELECT COUNT(*) FROM dbo.sample_1m`,
		`DELETE FROM dbo.sample_1m`,
		`UPDATE dbo.tag SET unit = 'x'`,
		`SELECT * FROM sync.sync_state`,
		`INSERT INTO sync.stg_energy_1m (run_id, bucket, tag_id, span_minutes, status) VALUES ('x', '2026-03-01T11:00:00', 1, 1, 0)`,
		`SELECT * FROM rpt.energy_daily`,
		`SELECT * FROM rpt.data_freshness`,
	} {
		mustFail(t, f.sync, "permission was denied", q)
	}

	// Report login: rpt views only.
	exec(t, f.admin, `INSERT INTO dbo.energy_1d (bucket, tag_id, energy, n_ok, n_gap, n_reset, minutes) VALUES ('2026-02-28T19:00:00', 2, 1500, 1440, 0, 0, 1440)`)
	if n := scalar[int](t, report, `SELECT COUNT(*) FROM rpt.energy_daily`); n != 1 {
		t.Fatalf("rpt.energy_daily rows = %d", n)
	}
	for _, v := range []string{"rpt.sample_hourly", "rpt.sample_daily", "rpt.data_freshness"} {
		_ = scalar[int](t, report, "SELECT COUNT(*) FROM "+v)
	}
	if rows := rowsOf(t, report, `SELECT stream, ok FROM rpt.data_freshness`); len(rows) != 1 || rows[0] != "sample_1m|true" {
		t.Fatalf("data_freshness = %v", rows)
	}
	for _, q := range []string{
		`SELECT COUNT(*) FROM dbo.energy_1d`,
		`SELECT COUNT(*) FROM dbo.energy_daily_v`,
		`SELECT COUNT(*) FROM dbo.tag`,
		`SELECT COUNT(*) FROM sync.sync_state`,
		`SELECT COUNT(*) FROM ops.job_run`,
		`INSERT INTO dbo.sample_1m (bucket, tag_id, n_good, n_total, quality) VALUES ('2026-03-01T11:00:00', 1, 0, 1, 2)`,
		`EXEC sync.get_state`,
	} {
		mustFail(t, report, "permission was denied", q)
	}
}

func TestUpsertMeta(t *testing.T) {
	f := newFixture(t)
	call := func(rev string) {
		exec(t, f.sync, tvp("site", "s", `('s1', N'Site One', 'Asia/Karachi', '2026-01-01T00:00:00')`, `('s2', N'Site 2', 'Asia/Karachi', '2026-01-02T00:00:00')`)+
			tvp("device", "d", `('mtr-10', 's1', N'Meter 10', 'pm5500', 10, N'tcp', 1, N'{}')`, `('mtr-11', 's2', N'Meter 11', 'pm5500', 11, N'tcp', 0, N'{"a":1}')`)+
			tvp("tag", "g", `(1, 'mtr-10', 'p_total', 'kW', 0, N'{}')`, `(2, 'mtr-10', 'e_imp', 'Wh', 1, N'{}')`, `(500, 'mtr-11', 'explicit', NULL, 0, N'{}')`)+
			tvp("config_revision", "c", fmt.Sprintf(`(7, 's1', REPLICATE('a', 64), N'%s', '2026-01-01T00:00:00')`, rev))+
			"EXEC sync.upsert_meta @sites = @s, @devices = @d, @tags = @g, @config_revisions = @c;")
	}
	call(`{"v":1}`)
	wantRows(t, rowsOf(t, f.admin, "SELECT id, name FROM dbo.site ORDER BY id"), "s1|Site One", "s2|Site 2")
	wantRows(t, rowsOf(t, f.admin, "SELECT id, enabled, meta FROM dbo.device ORDER BY id"), "mtr-10|true|{}", `mtr-11|false|{"a":1}`)
	wantRows(t, rowsOf(t, f.admin, "SELECT id, [key], ISNULL(unit, '~') FROM dbo.tag ORDER BY id"), "1|p_total|kW", "2|e_imp|Wh", "500|explicit|~")
	if st := stateOf(t, f.admin, "meta"); st != "~|~|~" {
		t.Fatalf("meta state = %s", st)
	}

	// Replay with a changed revision spec and without the second site's rows: nothing is deleted,
	// existing revisions are immutable.
	exec(t, f.sync, tvp("site", "s")+tvp("device", "d")+tvp("tag", "g")+
		tvp("config_revision", "c", `(7, 's1', REPLICATE('b', 64), N'{"v":2}', '2026-02-02T00:00:00')`, `(8, 's1', REPLICATE('c', 64), N'{"v":3}', '2026-02-03T00:00:00')`)+
		"EXEC sync.upsert_meta @sites = @s, @devices = @d, @tags = @g, @config_revisions = @c, @stream = NULL;")
	if n := count(t, f.admin, "dbo.site") + count(t, f.admin, "dbo.device") + count(t, f.admin, "dbo.tag"); n != 7 {
		t.Fatalf("meta rows = %d, want 7 (never delete)", n)
	}
	wantRows(t, rowsOf(t, f.admin, "SELECT id, spec FROM dbo.config_revision ORDER BY id"), `7|{"v":1}`, `8|{"v":3}`)
	// A changed name is applied, a tag keeps its explicit id.
	exec(t, f.sync, tvp("site", "s", `('s2', N'Site Two', 'Asia/Karachi', '2026-01-02T00:00:00')`)+tvp("device", "d")+
		tvp("tag", "g", `(500, 'mtr-11', 'explicit', 'kW', 1, N'{"x":1}')`)+tvp("config_revision", "c")+
		"EXEC sync.upsert_meta @sites = @s, @devices = @d, @tags = @g, @config_revisions = @c;")
	wantRows(t, rowsOf(t, f.admin, "SELECT name FROM dbo.site WHERE id = 's2'"), "Site Two")
	wantRows(t, rowsOf(t, f.admin, "SELECT id, unit, is_counter, meta FROM dbo.tag WHERE id = 500"), `500|kW|true|{"x":1}`)

	// One transaction: a bad device (unknown site) rolls back the site rows of the same call.
	mustFail(t, f.sync, "FOREIGN KEY", tvp("site", "s", `('s9', N'Site 9', 'Asia/Karachi', '2026-01-02T00:00:00')`)+
		tvp("device", "d", `('mtr-99', 'nope', N'x', 'pm5500', 1, N'tcp', 1, N'{}')`)+tvp("tag", "g")+tvp("config_revision", "c")+
		"EXEC sync.upsert_meta @sites = @s, @devices = @d, @tags = @g, @config_revisions = @c;")
	if n := scalar[int](t, f.admin, "SELECT COUNT(*) FROM dbo.site WHERE id = 's9'"); n != 0 {
		t.Fatalf("site s9 survived a failed upsert_meta")
	}
}

func TestAppendIdempotentAndAtomicState(t *testing.T) {
	f := newFixture(t)
	appendSM := func(wm, cur string, rows ...string) (int, error) {
		var n int
		err := f.sync.QueryRowContext(ctx(t), "SET NOCOUNT ON; "+tvp("sample_1m", "r", rows...)+
			"EXEC sync.append_sample_1m @rows = @r, @stream = N'sample_1m', @watermark = "+wm+", @cursor = "+cur+";").Scan(&n)
		return n, err
	}
	r0 := sm1(ts0, 1, "1.5", "1", "2", 3, 3, 0)
	r1 := sm1(ts1, 1, "2", "2", "2", 1, 1, 0)
	r2 := sm1(ts2, 1, "NULL", "NULL", "NULL", 0, 2, 2)

	if n, err := appendSM("'2026-03-01T10:03:00'", "N'c1'", r0, r1, r2); err != nil || n != 3 {
		t.Fatalf("first append = %d, %v", n, err)
	}
	if st := stateOf(t, f.admin, "sample_1m"); st != "2026-03-01T10:03:00|c1|~" {
		t.Fatalf("state = %s", st)
	}
	// Replay: nothing inserted, state unchanged.
	if n, err := appendSM("'2026-03-01T10:03:00'", "N'c1'", r0, r1, r2); err != nil || n != 0 {
		t.Fatalf("replay = %d, %v", n, err)
	}
	if st := stateOf(t, f.admin, "sample_1m"); st != "2026-03-01T10:03:00|c1|~" {
		t.Fatalf("state after replay = %s", st)
	}
	// Overlap: one old row, one new row.
	r3 := sm1("2026-03-01T10:03:00", 1, "5", "5", "5", 1, 1, 0)
	if n, err := appendSM("'2026-03-01T10:04:00'", "N'c2'", r2, r3); err != nil || n != 1 {
		t.Fatalf("overlap append = %d, %v", n, err)
	}
	if st := stateOf(t, f.admin, "sample_1m"); st != "2026-03-01T10:04:00|c2|~" {
		t.Fatalf("state = %s", st)
	}
	// NULL watermark keeps the old watermark and replaces the cursor.
	if n, err := appendSM("NULL", "N'c3'"); err != nil || n != 0 {
		t.Fatalf("empty append = %d, %v", n, err)
	}
	if st := stateOf(t, f.admin, "sample_1m"); st != "2026-03-01T10:04:00|c3|~" {
		t.Fatalf("state = %s", st)
	}

	// Atomic: a valid row plus a row whose tag does not exist. Nothing is inserted and the
	// state does not move.
	before := count(t, f.admin, "dbo.sample_1m")
	bad := sm1("2026-03-01T10:09:00", 9999, "1", "1", "1", 1, 1, 0)
	good := sm1("2026-03-01T10:08:00", 1, "1", "1", "1", 1, 1, 0)
	if _, err := appendSM("'2026-03-01T10:10:00'", "N'c9'", good, bad); err == nil || !strings.Contains(err.Error(), "FOREIGN KEY") {
		t.Fatalf("append with unknown tag: err = %v", err)
	}
	if n := count(t, f.admin, "dbo.sample_1m"); n != before {
		t.Fatalf("rows = %d after failed append, want %d", n, before)
	}
	if st := stateOf(t, f.admin, "sample_1m"); st != "2026-03-01T10:04:00|c3|~" {
		t.Fatalf("state moved on a failed append: %s", st)
	}

	// counter_reading and event append the same way.
	cr := tvp("counter_reading", "r", `('2026-03-01T10:00:00', 2, 12345678901234567890, 0)`, `('2026-03-01T10:01:00', 2, NULL, 2)`)
	call := "SET NOCOUNT ON; " + cr + "EXEC sync.append_counter_reading @rows = @r, @stream = N'counter_reading', @watermark = '2026-03-01T10:02:00', @cursor = NULL;"
	if n := scalar[int](t, f.sync, call); n != 2 {
		t.Fatalf("counter_reading inserted = %d", n)
	}
	if n := scalar[int](t, f.sync, call); n != 0 {
		t.Fatalf("counter_reading replay inserted = %d", n)
	}
	wantRows(t, rowsOf(t, f.admin, "SELECT CAST(value AS varchar(30)) FROM dbo.counter_reading WHERE value IS NOT NULL"), "12345678901234567890")
	ev := tvp("event", "r", `('00000000-0000-4000-8000-000000000001', '2026-03-01T10:00:00', 'mtr-10', 'comm_fail', N'{}')`,
		`('00000000-0000-4000-8000-000000000002', '2026-03-01T10:00:01.123456', NULL, 'svc', N'{"k":1}')`)
	call = "SET NOCOUNT ON; " + ev + "EXEC sync.append_event @rows = @r, @stream = N'event', @watermark = '2026-03-01T10:00:01.123456', @cursor = N'x';"
	if n := scalar[int](t, f.sync, call); n != 2 {
		t.Fatalf("event inserted = %d", n)
	}
	if n := scalar[int](t, f.sync, call); n != 0 {
		t.Fatalf("event replay inserted = %d", n)
	}
	// @stream NULL: rows only, no state row.
	exec(t, f.sync, tvp("counter_reading", "r", `('2026-03-01T10:05:00', 2, 5, 0)`)+"EXEC sync.append_counter_reading @rows = @r;")
	if n := count(t, f.admin, "sync.sync_state"); n != 3 {
		t.Fatalf("state rows = %d, want 3 (a NULL @stream must not create one)", n)
	}
}

// row literals valid for each range-replace table, inside the window [10:00, 11:00).
var rangeRow = map[string]string{
	"energy_1m": `('2026-03-01T10:00:00', 1, 10, 1, 0, 100, 110, '2026-03-01T09:59:00', '2026-03-01T10:00:00')`,
	"sample_1h": `('2026-03-01T10:00:00', 1, 2.5, 1, 4, 60, 60, 60)`,
	"sample_1d": `('2026-03-01T10:00:00', 1, 2.5, 1, 4, 60, 60, 60)`,
	"energy_1h": `('2026-03-01T10:00:00', 2, 1500, 60, 0, 0, 60)`,
	"energy_1d": `('2026-03-01T10:00:00', 2, 1500, 60, 0, 0, 60)`,
}

var rangeType = map[string]string{
	"energy_1m": "energy_1m", "sample_1h": "sample_rollup", "sample_1d": "sample_rollup",
	"energy_1h": "energy_rollup", "energy_1d": "energy_rollup",
}

func TestStageApplyEveryRangeTable(t *testing.T) {
	f := newFixture(t)
	for tbl, row := range rangeRow {
		stage := "SET NOCOUNT ON; " + tvp(rangeType[tbl], "r", row) + fmt.Sprintf("EXEC sync.stage_%s @run_id = N'run1', @rows = @r;", tbl)
		exec(t, f.sync, stage)
		exec(t, f.sync, stage) // a repeated stage call is harmless
		if n := count(t, f.admin, "sync.stg_"+tbl); n != 1 {
			t.Fatalf("%s: staged rows = %d", tbl, n)
		}
		got := rowsOf(t, f.sync, fmt.Sprintf("EXEC sync.apply_%s @run_id = N'run1', @from = '2026-03-01T10:00:00', @to = '2026-03-01T11:00:00', @stream = N'%s', @watermark = '2026-03-01T11:00:00', @cursor = NULL", tbl, tbl))
		wantRows(t, got, "0|1")
		if n := count(t, f.admin, "dbo."+tbl); n != 1 {
			t.Fatalf("%s: rows = %d", tbl, n)
		}
		if n := count(t, f.admin, "sync.stg_"+tbl); n != 0 {
			t.Fatalf("%s: stage not cleared (%d)", tbl, n)
		}
		if st := stateOf(t, f.admin, tbl); st != "2026-03-01T11:00:00|~|~" {
			t.Fatalf("%s: state = %s", tbl, st)
		}
	}
}

func TestApplyReplacesRange(t *testing.T) {
	f := newFixture(t)
	exec(t, f.admin, `INSERT INTO dbo.energy_1m (bucket, tag_id, delta, span_minutes, status) VALUES
	  ('2026-03-01T10:00:00', 1, 1, 1, 0), ('2026-03-01T10:01:00', 1, 2, 1, 0), ('2026-03-01T10:02:00', 1, 3, 1, 0),
	  ('2026-03-01T12:00:00', 1, 100, 1, 0),
	  ('2026-03-01T10:01:00', 2, 7, 1, 0)`)
	stage := func(run string, rows ...string) {
		exec(t, f.sync, tvp("energy_1m", "r", rows...)+fmt.Sprintf("EXEC sync.stage_energy_1m @run_id = N'%s', @rows = @r;", run))
	}
	apply := func(run string, only int) []string {
		return rowsOf(t, f.sync, fmt.Sprintf("EXEC sync.apply_energy_1m @run_id = N'%s', @from = '2026-03-01T10:00:00', @to = '2026-03-01T11:00:00', @stream = N'energy_1m', @watermark = '2026-03-01T11:00:00', @cursor = N'k', @staged_tags_only = %d", run, only))
	}
	stage("r1", `('2026-03-01T10:00:00', 1, 11, 1, 0, NULL, NULL, NULL, NULL)`, `('2026-03-01T10:01:00', 1, 22, 1, 0, NULL, NULL, NULL, NULL)`)
	// Only tag 1 is staged: its three rows in the range are replaced by two; tag 2 and the row
	// outside the range stay.
	wantRows(t, apply("r1", 1), "3|2")
	wantRows(t, rowsOf(t, f.admin, "SELECT tag_id, CONVERT(varchar(5), bucket, 108), delta FROM dbo.energy_1m ORDER BY tag_id, bucket"),
		"1|10:00|11", "1|10:01|22", "1|12:00|100", "2|10:01|7")
	if n := count(t, f.admin, "sync.stg_energy_1m"); n != 0 {
		t.Fatalf("stage not cleared: %d", n)
	}
	if st := stateOf(t, f.admin, "energy_1m"); st != "2026-03-01T11:00:00|k|~" {
		t.Fatalf("state = %s", st)
	}
	// Empty stage, restricted: nothing to delete. Unrestricted: the whole range goes (this is how
	// rows deleted at the source disappear).
	wantRows(t, apply("empty", 1), "0|0")
	wantRows(t, apply("empty", 0), "3|0")
	wantRows(t, rowsOf(t, f.admin, "SELECT tag_id, CONVERT(varchar(5), bucket, 108) FROM dbo.energy_1m"), "1|12:00")

	// Guards.
	mustFail(t, f.sync, "empty range", "EXEC sync.apply_energy_1m @run_id = N'x', @from = '2026-03-01T11:00:00', @to = '2026-03-01T11:00:00'")
	stage("out", `('2026-03-01T12:00:00', 1, 5, 1, 0, NULL, NULL, NULL, NULL)`)
	mustFail(t, f.sync, "outside", "EXEC sync.apply_energy_1m @run_id = N'out', @from = '2026-03-01T10:00:00', @to = '2026-03-01T11:00:00'")
	if n := count(t, f.admin, "dbo.energy_1m"); n != 1 {
		t.Fatalf("rows = %d after rejected apply", n)
	}
}

func TestApplyIsAtomic(t *testing.T) {
	f := newFixture(t)
	exec(t, f.admin, `INSERT INTO dbo.energy_1m (bucket, tag_id, delta, span_minutes, status) VALUES
	  ('2026-03-01T10:00:00', 1, 10, 1, 0), ('2026-03-01T10:01:00', 1, 20, 1, 0)`)
	exec(t, f.admin, `INSERT INTO sync.sync_state (stream, watermark, [cursor]) VALUES ('energy_1m', '2026-03-01T10:30:00', N'old')`)

	// The stage accepts a row that the target CHECK (status 2 needs a NULL delta) rejects.
	exec(t, f.sync, tvp("energy_1m", "r",
		`('2026-03-01T10:02:00', 1, 1, 1, 0, NULL, NULL, NULL, NULL)`,
		`('2026-03-01T10:03:00', 1, 5, 1, 2, NULL, NULL, NULL, NULL)`)+
		"EXEC sync.stage_energy_1m @run_id = N'bad', @rows = @r;")
	apply := "EXEC sync.apply_energy_1m @run_id = N'bad', @from = '2026-03-01T10:00:00', @to = '2026-03-01T11:00:00', @stream = N'energy_1m', @watermark = '2026-03-01T11:00:00', @cursor = N'new'"
	mustFail(t, f.sync, "energy_1m_reset_null_delta", apply)

	// The delete before the failed insert was rolled back, and so was the state update.
	wantRows(t, rowsOf(t, f.admin, "SELECT CONVERT(varchar(5), bucket, 108), delta FROM dbo.energy_1m ORDER BY bucket"), "10:00|10", "10:01|20")
	if st := stateOf(t, f.admin, "energy_1m"); st != "2026-03-01T10:30:00|old|~" {
		t.Fatalf("state changed by a failed apply: %s", st)
	}
	if n := count(t, f.admin, "sync.stg_energy_1m"); n != 2 {
		t.Fatalf("stage rows = %d, want 2 (stage must survive a failed apply)", n)
	}
	// The same run applies once the bad row is gone.
	exec(t, f.admin, `DELETE FROM sync.stg_energy_1m WHERE status = 2`)
	wantRows(t, rowsOf(t, f.sync, apply), "2|1")
	if st := stateOf(t, f.admin, "energy_1m"); st != "2026-03-01T11:00:00|new|~" {
		t.Fatalf("state = %s", st)
	}
}

func TestPurgeStaleStage(t *testing.T) {
	f := newFixture(t)
	for _, run := range []string{"old", "fresh"} {
		exec(t, f.sync, tvp("energy_1m", "r", `('2026-03-01T10:00:00', 1, 1, 1, 0, NULL, NULL, NULL, NULL)`)+
			fmt.Sprintf("EXEC sync.stage_energy_1m @run_id = N'%s', @rows = @r;", run)+
			tvp("sample_rollup", "q", `('2026-03-01T10:00:00', 1, 1, 1, 1, 1, 1, 1)`)+
			fmt.Sprintf("EXEC sync.stage_sample_1h @run_id = N'%s', @rows = @q;", run))
	}
	exec(t, f.admin, `UPDATE sync.stg_energy_1m SET staged_at = DATEADD(hour, -2, SYSUTCDATETIME()) WHERE run_id = 'old';
	  UPDATE sync.stg_sample_1h SET staged_at = DATEADD(hour, -2, SYSUTCDATETIME()) WHERE run_id = 'old'`)
	wantRows(t, rowsOf(t, f.sync, "EXEC sync.purge_stale_stage @older_than_minutes = 60"), "2")
	wantRows(t, rowsOf(t, f.admin, "SELECT run_id FROM sync.stg_energy_1m"), "fresh")
	wantRows(t, rowsOf(t, f.admin, "SELECT run_id FROM sync.stg_sample_1h"), "fresh")
	wantRows(t, rowsOf(t, f.sync, "EXEC sync.purge_stale_stage @older_than_minutes = 0"), "2")
	if n := count(t, f.admin, "sync.stg_energy_1m") + count(t, f.admin, "sync.stg_sample_1h"); n != 0 {
		t.Fatalf("stage rows left: %d", n)
	}
}

func TestSaveErrorAndFreshness(t *testing.T) {
	f := newFixture(t)
	report := loginAs(t, f.e, "ems_report_role")

	exec(t, f.sync, "EXEC sync.save_error @stream = N'energy_1m', @message = N'boom'")
	if st := stateOf(t, f.admin, "energy_1m"); st != "~|~|boom" {
		t.Fatalf("state = %s", st)
	}
	wantRows(t, rowsOf(t, f.sync, "EXEC sync.get_state @stream = N'energy_1m'"), "energy_1m|NULL|NULL|"+fmtVal(scalar[time.Time](t, f.admin, "SELECT updated_at FROM sync.sync_state"))+"|boom")
	wantRows(t, rowsOf(t, report, "SELECT stream, ok FROM rpt.data_freshness"), "energy_1m|false")

	// A long message is truncated, not rejected.
	exec(t, f.sync, "EXEC sync.save_error @stream = N'energy_1m', @message = @p1", strings.Repeat("x", 5000))
	if n := scalar[int](t, f.admin, "SELECT LEN(last_error) FROM sync.sync_state"); n != 2000 {
		t.Fatalf("error length = %d, want 2000", n)
	}

	// The next successful write clears the error and sets the watermark; the view shows the lag.
	exec(t, f.sync, tvp("energy_1m", "r")+"EXEC sync.stage_energy_1m @run_id = N'r', @rows = @r;")
	exec(t, f.sync, "EXEC sync.apply_energy_1m @run_id = N'r', @from = '2026-03-01T10:00:00', @to = '2026-03-01T11:00:00', @stream = N'energy_1m', @watermark = '2026-03-01T11:00:00'")
	if st := stateOf(t, f.admin, "energy_1m"); st != "2026-03-01T11:00:00|~|~" {
		t.Fatalf("state = %s", st)
	}
	wantRows(t, rowsOf(t, report, "SELECT stream, ok, CAST(CASE WHEN lag_seconds > 0 AND age_seconds >= 0 THEN 1 ELSE 0 END AS int) FROM rpt.data_freshness"), "energy_1m|true|1")
	wantRows(t, rowsOf(t, report, "SELECT CONVERT(varchar(19), watermark_local, 126) FROM rpt.data_freshness"), "2026-03-01T16:00:00")

	// get_state without argument lists every stream; an unknown stream returns no row.
	if rows := rowsOf(t, f.sync, "EXEC sync.get_state"); len(rows) != 1 {
		t.Fatalf("get_state rows = %v", rows)
	}
	if rows := rowsOf(t, f.sync, "EXEC sync.get_state @stream = N'nope'"); len(rows) != 0 {
		t.Fatalf("get_state(nope) = %v", rows)
	}
}

// Hand-computed fixture. Karachi day D starts 2026-02-28T19:00Z (local 2026-03-01 00:00); D-1
// starts 2026-02-27T19:00Z.
func TestFingerprints(t *testing.T) {
	f := newFixture(t)
	const (
		d1 = "2026-02-27T19:00:00.000000"
		d0 = "2026-02-28T19:00:00.000000"
	)
	exec(t, f.admin, `INSERT INTO dbo.sample_1m (bucket, tag_id, [avg], [min], [max], n_good, n_total, quality) VALUES
	  ('2026-02-28T18:59:00', 1, 1, 1, 1, 1, 1, 0),
	  ('2026-02-28T19:00:00', 1, 2, 1.5, 2.5, 3, 4, 0),
	  ('2026-03-01T10:00:00', 1, NULL, NULL, NULL, 0, 2, 2),
	  ('2026-03-01T10:01:00', 1, 4, 0.5, 9, 5, 5, 0),
	  ('2026-03-01T10:00:00', 2, 7, 7, 7, 1, 1, 0)`)
	exec(t, f.admin, `INSERT INTO dbo.counter_reading ([time], tag_id, value, quality) VALUES
	  ('2026-02-28T18:00:00', 2, 100, 0), ('2026-02-28T20:00:00', 2, 1000, 0),
	  ('2026-03-01T10:00:00', 2, 2500, 0), ('2026-03-01T11:00:00', 2, NULL, 2)`)
	exec(t, f.admin, `INSERT INTO dbo.energy_1m (bucket, tag_id, delta, span_minutes, status, prev_value, cur_value, prev_time, cur_time) VALUES
	  ('2026-03-01T10:00:00', 2, 10, 1, 0, 100, 110, '2026-03-01T09:59:00', '2026-03-01T10:01:00'),
	  ('2026-03-01T10:01:00', 2, 25, 5, 1, 110, 135, '2026-03-01T10:01:00', '2026-03-01T10:06:00'),
	  ('2026-03-01T10:06:00', 2, NULL, 1, 2, NULL, NULL, '2026-03-01T10:06:00', '2026-03-01T10:07:00'),
	  ('2026-03-01T10:07:00', 2, 5, 1, 3, 135, 5, '2026-03-01T10:07:00', '2026-03-01T10:08:00')`)
	exec(t, f.admin, `INSERT INTO dbo.event (id, [time], device_id, kind) VALUES
	  ('00000000-0000-4000-8000-00000000000a', '2026-02-28T18:59:59.999999', 'mtr-10', 'comm_fail'),
	  ('00000000-0000-4000-8000-00000000000b', '2026-02-28T19:00:00', 'mtr-10', 'comm_restored'),
	  ('00000000-0000-4000-8000-00000000000c', '2026-03-01T12:30:15.123456', NULL, 'svc')`)
	exec(t, f.admin, `INSERT INTO dbo.energy_1h (bucket, tag_id, energy, n_ok, n_gap, n_reset, minutes) VALUES
	  ('2026-03-01T10:00:00', 2, 100, 60, 0, 0, 60), ('2026-03-01T11:00:00', 2, 200, 59, 1, 0, 60)`)
	exec(t, f.admin, `INSERT INTO dbo.sample_1d (bucket, tag_id, [avg], [min], [max], n_good, n_total, n_minutes) VALUES
	  ('2026-02-28T19:00:00', 1, 2.5, 1, 4, 1440, 1440, 1440)`)

	const all = "@from = '2026-02-20', @to = '2026-03-10'"
	// sample_1m: n, sum(n_good), sum(n_total), sum(quality), min(min), max(max).
	wantRows(t, rowsOf(t, f.sync, "EXEC sync.fingerprint_sample_1m "+all),
		"1|"+d1+"|1|1|1|0|1|1",
		"1|"+d0+"|3|8|11|2|0.5|9",
		"2|"+d0+"|1|1|1|0|7|7")
	// Tag filter (JSON array).
	wantRows(t, rowsOf(t, f.sync, "EXEC sync.fingerprint_sample_1m "+all+", @tag_ids = N'[2]'"), "2|"+d0+"|1|1|1|0|7|7")
	// Half-open window: the 10:01 row (the upper bound) and day D-1 are excluded; day D keeps the
	// 19:00 row (the lower bound is inclusive). min(min) ignores the NULL.
	wantRows(t, rowsOf(t, f.sync, "EXEC sync.fingerprint_sample_1m @from = '2026-02-28T19:00:00', @to = '2026-03-01T10:01:00', @tag_ids = N'[1,2]'"),
		"1|"+d0+"|2|3|6|2|1.5|2.5",
		"2|"+d0+"|1|1|1|0|7|7")
	// counter_reading: n, sum(value), sum(quality), max(time).
	wantRows(t, rowsOf(t, f.sync, "EXEC sync.fingerprint_counter_reading "+all),
		"2|"+d1+"|1|100|0|2026-02-28T18:00:00.000000",
		"2|"+d0+"|3|3500|2|2026-03-01T11:00:00.000000")
	// energy_1m: n, sum(delta), sum(status), sum(span_minutes), max(cur_time).
	wantRows(t, rowsOf(t, f.sync, "EXEC sync.fingerprint_energy_1m "+all),
		"2|"+d0+"|4|40|6|8|2026-03-01T10:08:00.000000")
	// event: per day n, max(time); tag_id is 0. Microseconds survive.
	wantRows(t, rowsOf(t, f.sync, "EXEC sync.fingerprint_event "+all),
		"0|"+d1+"|1|2026-02-28T18:59:59.999999",
		"0|"+d0+"|2|2026-03-01T12:30:15.123456")
	// Rollups: n, sums of the exact columns.
	wantRows(t, rowsOf(t, f.sync, "EXEC sync.fingerprint_energy_1h "+all), "2|"+d0+"|2|300|119|1|0|120")
	wantRows(t, rowsOf(t, f.sync, "EXEC sync.fingerprint_sample_1d "+all), "1|"+d0+"|1|1440|1440|1440|1|4")
	for _, p := range []string{"sample_1h", "energy_1d"} {
		if rows := rowsOf(t, f.sync, "EXEC sync.fingerprint_"+p+" "+all); len(rows) != 0 {
			t.Fatalf("%s: rows = %v, want none", p, rows)
		}
	}
	// A staged row does not show up in a fingerprint of the target.
	exec(t, f.sync, tvp("energy_1m", "r", `('2026-03-01T10:30:00', 2, 99, 1, 0, NULL, NULL, NULL, NULL)`)+"EXEC sync.stage_energy_1m @run_id = N'r', @rows = @r;")
	wantRows(t, rowsOf(t, f.sync, "EXEC sync.fingerprint_energy_1m "+all),
		"2|"+d0+"|4|40|6|8|2026-03-01T10:08:00.000000")
}

// The driver sends a table-valued parameter: this proves the role can see and use the type from
// Go (the driver reads the type's columns from the catalog), including nullable pointers and an
// empty (non-nil) slice.
func TestDriverTableValuedParameter(t *testing.T) {
	f := newFixture(t)
	type row struct {
		Bucket  time.Time
		TagID   int32
		Avg     *float64
		Min     *float64
		Max     *float64
		NGood   int32
		NTotal  int32
		Quality int16
	}
	one, two := 1.5, 2.5
	b := time.Date(2026, 3, 1, 10, 0, 0, 123456000, time.UTC)
	rows := []row{
		{Bucket: b, TagID: 1, Avg: &one, Min: &one, Max: &two, NGood: 3, NTotal: 3, Quality: 0},
		{Bucket: b.Add(time.Minute), TagID: 1, NGood: 0, NTotal: 2, Quality: 2},
	}
	q := "EXEC sync.append_sample_1m @rows = @rows, @stream = @stream, @watermark = @wm, @cursor = @cur"
	args := func(v []row) []any {
		return []any{
			sql.Named("rows", mssql.TVP{TypeName: "sync.tt_sample_1m", Value: v}),
			sql.Named("stream", "sample_1m"),
			sql.Named("wm", b.Add(2*time.Minute)),
			sql.Named("cur", "drv"),
		}
	}
	var n int
	if err := f.sync.QueryRowContext(ctx(t), q, args(rows)...).Scan(&n); err != nil || n != 2 {
		t.Fatalf("append via driver TVP = %d, %v", n, err)
	}
	if err := f.sync.QueryRowContext(ctx(t), q, args(rows)...).Scan(&n); err != nil || n != 0 {
		t.Fatalf("replay via driver TVP = %d, %v", n, err)
	}
	if err := f.sync.QueryRowContext(ctx(t), q, args([]row{})...).Scan(&n); err != nil || n != 0 {
		t.Fatalf("empty TVP = %d, %v", n, err)
	}
	wantRows(t, rowsOf(t, f.admin, "SELECT CONVERT(varchar(30), bucket, 126), tag_id, [avg], n_good FROM dbo.sample_1m ORDER BY bucket"),
		"2026-03-01T10:00:00.123456|1|1.5|3", "2026-03-01T10:01:00.123456|1|NULL|0")
	if st := stateOf(t, f.admin, "sample_1m"); st != "2026-03-01T10:02:00|drv|~" {
		t.Fatalf("state = %s", st)
	}
}

func TestMigrationsUpDownUp(t *testing.T) {
	e := mstest.NewEmpty(t)
	dir, err := mstest.FindMigrationsDir()
	if err != nil {
		t.Fatal(err)
	}
	m, err := migrate.NewFromDir(e.DB, dir)
	if err != nil {
		t.Fatal(err)
	}
	version := func() int64 {
		v, dirty, err := m.Version(ctx(t))
		if err != nil || dirty {
			t.Fatalf("version = %d dirty=%v err=%v", v, dirty, err)
		}
		return v
	}
	objects := func() (procs, types, grants int) {
		procs = scalar[int](t, e.DB, "SELECT COUNT(*) FROM sys.procedures WHERE schema_id = SCHEMA_ID(N'sync')")
		types = scalar[int](t, e.DB, "SELECT COUNT(*) FROM sys.table_types tt JOIN sys.schemas s ON s.schema_id = tt.schema_id WHERE s.name = N'sync'")
		// schema (class 3) and type (class 6) grants to the two roles
		grants = scalar[int](t, e.DB, `SELECT COUNT(*) FROM sys.database_permissions p JOIN sys.database_principals r ON r.principal_id = p.grantee_principal_id
		  WHERE r.name IN (N'ems_sync_role', N'ems_report_role') AND p.class IN (3, 6) AND p.state IN ('G', 'W')`)
		return
	}
	for round := 1; round <= 2; round++ {
		if _, err := m.Up(ctx(t)); err != nil {
			t.Fatalf("round %d up: %v", round, err)
		}
		if version() != m.Latest() || m.Latest() < 6 {
			t.Fatalf("version %d, latest %d", version(), m.Latest())
		}
		p, ty, g := objects()
		if p < 30 || ty != 10 || g < 11 {
			t.Fatalf("round %d: procs=%d types=%d grants=%d", round, p, ty, g)
		}
		// A role member (what bootstrap.sql does) must not block the down migrations.
		exec(t, e.DB, "CREATE USER [t_member] WITHOUT LOGIN; ALTER ROLE ems_sync_role ADD MEMBER [t_member];")
		exec(t, e.DB, "INSERT INTO sync.sync_state (stream) VALUES ('x')")

		// Down to 0005: the sync objects and grants are gone, the roles stay.
		if _, err := m.Steps(ctx(t), -int(m.Latest()-5)); err != nil {
			t.Fatalf("round %d down to 0005: %v", round, err)
		}
		if v := version(); v != 5 {
			t.Fatalf("version after down = %d, want 5", v)
		}
		if p, ty, g := objects(); p != 0 || ty != 0 || g != 0 {
			t.Fatalf("round %d: leftovers procs=%d types=%d grants=%d", round, p, ty, g)
		}
		if n := scalar[int](t, e.DB, "SELECT COUNT(*) FROM sys.schemas WHERE name = N'sync'"); n != 0 {
			t.Fatalf("schema sync still exists")
		}
		if n := scalar[int](t, e.DB, "SELECT COUNT(*) FROM sys.views v JOIN sys.schemas s ON s.schema_id = v.schema_id WHERE s.name = N'rpt' AND v.name = N'data_freshness'"); n != 0 {
			t.Fatalf("rpt.data_freshness still exists")
		}
		// Everything down (0005 strips members and drops the roles), then up again.
		if _, err := m.Down(ctx(t)); err != nil {
			t.Fatalf("round %d full down: %v", round, err)
		}
		if v := version(); v != 0 {
			t.Fatalf("version after full down = %d", v)
		}
		if n := scalar[int](t, e.DB, "SELECT COUNT(*) FROM sys.database_principals WHERE name LIKE N'ems[_]%'"); n != 0 {
			t.Fatalf("roles left after full down: %d", n)
		}
		exec(t, e.DB, "DROP USER [t_member]")
	}
}
