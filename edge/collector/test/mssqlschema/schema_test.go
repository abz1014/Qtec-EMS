// Package mssqlschema holds the schema tests of the SQL Server canonical schema
// (db/mssql/migrations). They need EMS_TEST_MSSQL_DSN and skip without it.
// Test names follow docs/db-contract.md.
package mssqlschema

import (
	"context"
	"database/sql"
	"fmt"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/mstest"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

const (
	t0 = "2026-03-01T10:00:00.123456"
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

// seed inserts site s1, device mtr-10 and tags 1 (analog p_total) and 2 (counter e_imp, Wh).
func seed(t testing.TB, db *sql.DB) {
	t.Helper()
	exec(t, db, `INSERT INTO dbo.site (id, name) VALUES ('s1', N'Site 1')`)
	exec(t, db, `INSERT INTO dbo.device (id, site_id, name, template, unit_id, connection) VALUES ('mtr-10', 's1', N'Meter 10', 'pm5500', 10, N'tcp')`)
	exec(t, db, `INSERT INTO dbo.tag (device_id, [key], unit, is_counter) VALUES ('mtr-10', 'p_total', 'kW', 0), ('mtr-10', 'e_imp', 'Wh', 1)`)
}

func TestQualityCheckRejectsStale(t *testing.T) {
	db := mstest.New(t).DB
	seed(t, db)
	for _, tc := range []struct{ table, cols, vals string }{
		{"dbo.sample", "[time], tag_id, value, quality", "'" + t0 + "', 1, NULL, %d"},
		{"dbo.counter_reading", "[time], tag_id, value, quality", "'" + t0 + "', 2, NULL, %d"},
		{"dbo.sample_1m", "bucket, tag_id, n_good, n_total, quality", "'" + t0 + "', 1, 0, 1, %d"},
	} {
		for _, q := range []int{0, 2, 3, 4} {
			exec(t, db, fmt.Sprintf("INSERT INTO %s (%s) VALUES ("+tc.vals+")", tc.table, tc.cols, q))
			exec(t, db, fmt.Sprintf("DELETE FROM %s", tc.table))
		}
		for _, q := range []int{1, 5, -1} {
			mustFail(t, db, "quality_check", fmt.Sprintf("INSERT INTO %s (%s) VALUES ("+tc.vals+")", tc.table, tc.cols, q))
		}
	}
}

func TestSampleAvgNGoodCoupling(t *testing.T) {
	db := mstest.New(t).DB
	seed(t, db)
	ins := func(avg, min, max string, good, total int) error {
		_, err := db.ExecContext(ctx(t), fmt.Sprintf(
			"INSERT INTO dbo.sample_1m (bucket, tag_id, [avg], [min], [max], n_good, n_total, quality) VALUES ('%s', 1, %s, %s, %s, %d, %d, 0)",
			t0, avg, min, max, good, total))
		return err
	}
	clear := func() { exec(t, db, "DELETE FROM dbo.sample_1m") }
	if err := ins("1.5", "1", "2", 3, 3); err != nil {
		t.Fatalf("valid row rejected: %v", err)
	}
	clear()
	if err := ins("NULL", "NULL", "NULL", 0, 2); err != nil {
		t.Fatalf("all-null row with n_good=0 rejected: %v", err)
	}
	clear()
	for name, c := range map[string]struct {
		avg, min, max string
		good, total   int
		want          string
	}{
		"avg set with n_good 0":  {"1", "1", "1", 0, 2, "sample_1m_avg_null_check"},
		"avg null with n_good>0": {"NULL", "NULL", "NULL", 1, 2, "sample_1m_avg_null_check"},
		"min null with avg":      {"1", "NULL", "1", 1, 1, "sample_1m_minmax_null_check"},
		"max set without avg":    {"NULL", "NULL", "1", 0, 1, "sample_1m_minmax_null_check"},
		"n_good above n_total":   {"1", "1", "1", 3, 2, "sample_1m_counts_check"},
		"negative n_good":        {"NULL", "NULL", "NULL", -1, 2, "sample_1m_counts_check"},
	} {
		err := ins(c.avg, c.min, c.max, c.good, c.total)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: err = %v, want %s", name, err, c.want)
		}
		clear()
	}
}

func TestEnergyStatusDeltaChecks(t *testing.T) {
	db := mstest.New(t).DB
	seed(t, db)
	ins := func(bucketMin int, status int, delta string) error {
		_, err := db.ExecContext(ctx(t), fmt.Sprintf(
			"INSERT INTO dbo.energy_1m (bucket, tag_id, delta, span_minutes, status) VALUES (DATEADD(minute, %d, '2026-03-01'), 2, %s, 1, %d)",
			bucketMin, delta, status))
		return err
	}
	for i, tc := range []struct {
		status int
		delta  string
	}{{0, "10"}, {1, "10"}, {3, "10"}, {2, "NULL"}} {
		if err := ins(i, tc.status, tc.delta); err != nil {
			t.Errorf("status %d delta %s rejected: %v", tc.status, tc.delta, err)
		}
	}
	for i, tc := range []struct {
		status int
		delta  string
		want   string
	}{
		{2, "5", "energy_1m_reset_null_delta"},
		{0, "NULL", "energy_1m_delta_present"},
		{1, "NULL", "energy_1m_delta_present"},
		{3, "NULL", "energy_1m_delta_present"},
		{4, "1", "energy_1m_status_check"},
	} {
		err := ins(100+i, tc.status, tc.delta)
		if err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("status %d delta %s: err = %v, want %s", tc.status, tc.delta, err, tc.want)
		}
	}
}

func TestJsonCheckRejectsInvalid(t *testing.T) {
	db := mstest.New(t).DB
	seed(t, db)
	mustFail(t, db, "ck_device_meta_json", `INSERT INTO dbo.device (id, site_id, name, template, unit_id, connection, meta) VALUES ('d2', 's1', N'x', 't', 1, N'c', N'{oops')`)
	mustFail(t, db, "ck_tag_meta_json", `INSERT INTO dbo.tag (device_id, [key], meta) VALUES ('mtr-10', 'k2', N'not json')`)
	mustFail(t, db, "ck_event_detail_json", `INSERT INTO dbo.event (id, [time], kind, detail) VALUES ('00000000-0000-0000-0000-000000000001', '2026-03-01', 'k', N'[1,')`)
	mustFail(t, db, "ck_config_revision_spec_json", `INSERT INTO dbo.config_revision (site_id, sha256, spec) VALUES ('s1', REPLICATE('a', 64), N'')`)
	exec(t, db, `INSERT INTO dbo.device (id, site_id, name, template, unit_id, connection, meta) VALUES ('d3', 's1', N'x', 't', 1, N'c', N'{"ct":200,"nested":{"a":[1,2]}}')`)
	exec(t, db, `INSERT INTO dbo.event (id, [time], kind, detail) VALUES ('00000000-0000-0000-0000-000000000002', '2026-03-01', 'k', N'[]')`)
	if got := scalar[string](t, db, `SELECT JSON_VALUE(meta, '$.ct') FROM dbo.device WHERE id = 'd3'`); got != "200" {
		t.Fatalf("JSON_VALUE = %q", got)
	}
}

func TestIdentifierCaseSensitive(t *testing.T) {
	db := mstest.New(t).DB
	exec(t, db, `INSERT INTO dbo.site (id, name) VALUES ('s1', N'a'), ('S1', N'b')`)
	exec(t, db, `INSERT INTO dbo.device (id, site_id, name, template, unit_id, connection) VALUES ('mtr-10', 's1', N'a', 't', 1, N'c'), ('MTR-10', 'S1', N'b', 't', 1, N'c')`)
	exec(t, db, `INSERT INTO dbo.tag (device_id, [key]) VALUES ('mtr-10', 'p_total'), ('mtr-10', 'P_TOTAL')`)
	if n := scalar[int](t, db, `SELECT COUNT(*) FROM dbo.device WHERE id = 'mtr-10'`); n != 1 {
		t.Fatalf("lookup by lowercase id matched %d rows, want 1", n)
	}
	if n := scalar[int](t, db, `SELECT COUNT(*) FROM dbo.tag WHERE [key] = 'p_total'`); n != 1 {
		t.Fatalf("lookup by lowercase key matched %d rows, want 1", n)
	}
	mustFail(t, db, "pk_device", `INSERT INTO dbo.device (id, site_id, name, template, unit_id, connection) VALUES ('mtr-10', 's1', N'dup', 't', 1, N'c')`)
	mustFail(t, db, "uq_tag_device_key", `INSERT INTO dbo.tag (device_id, [key]) VALUES ('mtr-10', 'p_total')`)
	// code-point order: uppercase sorts before lowercase.
	if first := scalar[string](t, db, `SELECT TOP 1 id FROM dbo.site ORDER BY id`); first != "S1" {
		t.Fatalf("binary order: first id = %q, want S1", first)
	}
}

func TestEventIdFormatCheck(t *testing.T) {
	db := mstest.New(t).DB
	ins := func(id string) error {
		_, err := db.ExecContext(ctx(t), `INSERT INTO dbo.event (id, [time], kind) VALUES (@p1, '2026-03-01', 'k')`, id)
		return err
	}
	if err := ins("0a1b2c3d-4e5f-6789-abcd-ef0123456789"); err != nil {
		t.Fatalf("valid lowercase uuid rejected: %v", err)
	}
	for _, bad := range []string{
		"0A1B2C3D-4E5F-6789-ABCD-EF0123456789", // uppercase
		"0a1b2c3d4e5f6789abcdef0123456789",     // no dashes
		"0a1b2c3d-4e5f-6789-abcd-ef012345678",  // short
		"0a1b2c3d-4e5f-6789-abcd-ef012345678g", // non-hex
	} {
		if err := ins(bad); err == nil || !strings.Contains(err.Error(), "ck_event_id_format") {
			t.Errorf("id %q: err = %v, want ck_event_id_format", bad, err)
		}
	}
	// (time, id) order is binary on lowercase hex.
	exec(t, db, `DELETE FROM dbo.event`)
	for _, id := range []string{"b0000000-0000-0000-0000-000000000000", "a0000000-0000-0000-0000-000000000000", "0f000000-0000-0000-0000-000000000000"} {
		if err := ins(id); err != nil {
			t.Fatal(err)
		}
	}
	if first := scalar[string](t, db, `SELECT TOP 1 id FROM dbo.event ORDER BY [time], id`); first != "0f000000-0000-0000-0000-000000000000" {
		t.Fatalf("first id by (time, id) = %s", first)
	}
}

func TestTimestampMicrosecondRoundTrip(t *testing.T) {
	db := mstest.New(t).DB
	seed(t, db)
	want := time.Date(2026, 3, 1, 10, 0, 0, 123456000, time.UTC)
	exec(t, db, `INSERT INTO dbo.counter_reading ([time], tag_id, value, quality) VALUES (@p1, 2, 12345678901234567890, 0)`, want)
	var got time.Time
	var val string
	if err := db.QueryRowContext(ctx(t), `SELECT [time], CAST(value AS varchar(40)) FROM dbo.counter_reading`).Scan(&got, &val); err != nil {
		t.Fatal(err)
	}
	if !got.Equal(want) {
		t.Fatalf("time round trip: got %s want %s", got.Format(time.RFC3339Nano), want.Format(time.RFC3339Nano))
	}
	if val != "12345678901234567890" {
		t.Fatalf("decimal(20,0) round trip: %s", val)
	}
	if p := scalar[int](t, db, `SELECT DATETIME_PRECISION FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'counter_reading' AND COLUMN_NAME = 'time'`); p != 6 {
		t.Fatalf("time column precision = %d, want 6", p)
	}
}

func TestExplicitIdInsertAccepted(t *testing.T) {
	db := mstest.New(t).DB
	seed(t, db)
	// default ids came from the sequence: 1, 2
	if ids := scalar[string](t, db, `SELECT STRING_AGG(CAST(id AS varchar(10)), ',') WITHIN GROUP (ORDER BY id) FROM dbo.tag`); ids != "1,2" {
		t.Fatalf("sequence ids = %s", ids)
	}
	// explicit ids work without IDENTITY_INSERT, for int and bigint
	exec(t, db, `INSERT INTO dbo.tag (id, device_id, [key]) VALUES (500, 'mtr-10', 'explicit')`)
	exec(t, db, `INSERT INTO dbo.config_revision (id, site_id, sha256, spec) VALUES (9000000000, 's1', REPLICATE('a', 64), N'{}')`)
	// same sha256 twice is allowed (not unique)
	exec(t, db, `INSERT INTO dbo.config_revision (site_id, sha256, spec) VALUES ('s1', REPLICATE('a', 64), N'{}')`)
	// the sequence is independent: restarting it after a backfill is the cutover step.
	exec(t, db, `ALTER SEQUENCE dbo.tag_id_seq RESTART WITH 501`)
	exec(t, db, `INSERT INTO dbo.tag (device_id, [key]) VALUES ('mtr-10', 'after_restart')`)
	if id := scalar[int](t, db, `SELECT id FROM dbo.tag WHERE [key] = 'after_restart'`); id != 501 {
		t.Fatalf("id after restart = %d", id)
	}
}

func TestRetentionSeedAndRoles(t *testing.T) {
	db := mstest.New(t).DB
	got := scalar[string](t, db, `SELECT STRING_AGG(table_name + '=' + CAST(keep_days AS varchar(10)), ',') WITHIN GROUP (ORDER BY table_name) FROM ops.retention_policy`)
	if got != "sample=90,sample_1m=730" {
		t.Fatalf("retention seed = %s", got)
	}
	roles := scalar[string](t, db, `SELECT STRING_AGG(name, ',') WITHIN GROUP (ORDER BY name) FROM sys.database_principals WHERE type = 'R' AND name LIKE 'ems[_]%'`)
	if roles != "ems_app_role,ems_report_role,ems_sync_role" {
		t.Fatalf("roles = %s", roles)
	}
	exec(t, db, `INSERT INTO ops.job_run (job) VALUES ('retention')`)
	mustFail(t, db, "ck_retention_policy_days", `INSERT INTO ops.retention_policy (table_name, keep_days) VALUES ('event', 0)`)
}

func TestReportViews(t *testing.T) {
	db := mstest.New(t).DB
	seed(t, db)
	// 2026-03-01 Karachi day starts 2026-02-28 19:00 UTC.
	exec(t, db, `INSERT INTO dbo.energy_1d (bucket, tag_id, energy, n_ok, n_gap, n_reset, minutes) VALUES
	  ('2026-02-28T19:00:00', 2, 1500, 1439, 0, 0, 1440),
	  ('2026-02-27T19:00:00', 2, 2500, 1000, 1, 0, 1440)`)
	exec(t, db, `INSERT INTO dbo.sample_1h (bucket, tag_id, [avg], [min], [max], n_good, n_total, n_minutes) VALUES ('2026-03-01T10:00:00', 1, 2.5, 1, 4, 60, 60, 60)`)
	exec(t, db, `INSERT INTO dbo.sample_1d (bucket, tag_id, [avg], [min], [max], n_good, n_total, n_minutes) VALUES ('2026-02-28T19:00:00', 1, 2.5, 1, 4, 1440, 1440, 1440)`)

	type row struct {
		date     string
		kwh      sql.NullString
		complete bool
		expected int64
	}
	rows, err := db.QueryContext(ctx(t), `SELECT CONVERT(varchar(10), local_date, 23), CAST(energy_kwh AS varchar(40)), complete, expected_minutes FROM rpt.energy_daily ORDER BY local_date`)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	var got []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.date, &r.kwh, &r.complete, &r.expected); err != nil {
			t.Fatal(err)
		}
		got = append(got, r)
	}
	if len(got) != 2 || got[0].date != "2026-02-28" || got[1].date != "2026-03-01" {
		t.Fatalf("local dates = %+v", got)
	}
	if got[1].kwh.String != "1.500000" || got[0].kwh.String != "2.500000" {
		t.Fatalf("kWh = %+v", got)
	}
	if got[0].complete || got[0].expected != 1440 {
		t.Fatalf("day with a gap must be incomplete: %+v", got[0])
	}
	if !got[1].complete || got[1].expected != 1440 {
		t.Fatalf("full day must be complete: %+v", got[1])
	}
	// energy_daily_v keeps the PG columns
	if kwh := scalar[string](t, db, `SELECT CAST(energy_kwh AS varchar(40)) FROM dbo.energy_daily_v WHERE [day] = '2026-02-28T19:00:00'`); kwh != "1.500000" {
		t.Fatalf("energy_daily_v kwh = %s", kwh)
	}
	if v := scalar[sql.NullString](t, db, `SELECT CAST(energy_kvarh AS varchar(40)) FROM dbo.energy_daily_v WHERE [day] = '2026-02-28T19:00:00'`); v.Valid {
		t.Fatalf("kvarh must be NULL for a Wh tag, got %v", v)
	}
	if h := scalar[string](t, db, `SELECT CONVERT(varchar(19), hour_local, 126) FROM rpt.sample_hourly`); h != "2026-03-01T15:00:00" {
		t.Fatalf("hour_local = %s", h)
	}
	if d := scalar[string](t, db, `SELECT CONVERT(varchar(10), local_date, 23) FROM rpt.sample_daily`); d != "2026-03-01" {
		t.Fatalf("sample_daily local_date = %s", d)
	}
}

// The inline +5h expression of the contract must equal AT TIME ZONE for the whole contract range.
func TestKarachiOffsetEqualsAtTimeZone(t *testing.T) {
	db := mstest.New(t).DB
	var bad sql.NullString
	err := db.QueryRowContext(ctx(t), `
WITH d AS (SELECT CAST('2010-01-01' AS datetime2(6)) AS u UNION ALL SELECT DATEADD(hour, 7, u) FROM d WHERE u < '2040-12-31' )
SELECT TOP 1 CONVERT(varchar(40), u, 126) FROM d
 WHERE DATEADD(hour, 5, u) <> CAST(CAST(u AS datetimeoffset) AT TIME ZONE 'Pakistan Standard Time' AS datetime2(6))
OPTION (MAXRECURSION 0)`).Scan(&bad)
	if err == sql.ErrNoRows {
		return
	}
	if err != nil {
		t.Skipf("AT TIME ZONE 'Pakistan Standard Time' unavailable on this server: %v", err)
	}
	t.Fatalf("offset differs from AT TIME ZONE at %s", bad.String)
}

// TestSchemaParity compares table and column names with the PostgreSQL schema.
// It needs both EMS_TEST_MSSQL_DSN and EMS_TEST_DSN (PostgreSQL + TimescaleDB).
func TestSchemaParity(t *testing.T) {
	ms := mstest.New(t).DB
	pgDSN := pgtest.New(t) // skips without EMS_TEST_DSN
	pg, err := pgx.Connect(ctx(t), pgDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = pg.Close(context.Background()) }()

	tables := []string{"site", "device", "tag", "config_revision", "sample", "counter_reading", "event",
		"sample_1m", "sample_1h", "sample_1d", "energy_1m", "energy_1h", "energy_1d", "energy_daily_v"}
	in := "'" + strings.Join(tables, "','") + "'"

	pgCols := map[string][]string{}
	prows, err := pg.Query(ctx(t), `SELECT table_name, column_name FROM information_schema.columns
		WHERE table_schema = 'public' AND table_name IN (`+in+`) ORDER BY table_name, ordinal_position`)
	if err != nil {
		t.Fatal(err)
	}
	for prows.Next() {
		var tn, cn string
		if err := prows.Scan(&tn, &cn); err != nil {
			t.Fatal(err)
		}
		pgCols[tn] = append(pgCols[tn], cn)
	}
	prows.Close()

	msCols := map[string][]string{}
	mrows, err := ms.QueryContext(ctx(t), `SELECT TABLE_NAME, COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
		WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME IN (`+in+`) ORDER BY TABLE_NAME, ORDINAL_POSITION`)
	if err != nil {
		t.Fatal(err)
	}
	for mrows.Next() {
		var tn, cn string
		if err := mrows.Scan(&tn, &cn); err != nil {
			t.Fatal(err)
		}
		msCols[tn] = append(msCols[tn], cn)
	}
	_ = mrows.Close()

	for _, tn := range tables {
		p, m := append([]string(nil), pgCols[tn]...), append([]string(nil), msCols[tn]...)
		if len(p) == 0 || len(m) == 0 {
			t.Errorf("%s: missing (pg %d cols, mssql %d cols)", tn, len(p), len(m))
			continue
		}
		sort.Strings(p)
		sort.Strings(m)
		if strings.Join(p, ",") != strings.Join(m, ",") {
			t.Errorf("%s: columns differ\n pg    %v\n mssql %v", tn, p, m)
		}
	}
}
