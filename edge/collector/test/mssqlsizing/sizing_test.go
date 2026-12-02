//go:build sizing

package mssqlsizing

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/mstest"
)

// One synthetic meter-year (plan 4.4): 28 tags at 60 s = 24 analog (sample_1m) + 4 counters
// (counter_reading, energy_1m). The year is Karachi calendar 2026 (365 days, 525 600 minutes), so the
// daily buckets start at 19:00 UTC. Everything is generated server-side with set-based T-SQL (no
// client round trips), so the full year is measured; nothing is extrapolated.
const (
	startUTC     = "2025-12-31T19:00:00"
	minutesYear  = 525600
	analogTags   = 24
	counterTags  = 4
	wantSample1m = analogTags * minutesYear
	wantCounter  = counterTags * minutesYear
	wantEnergy1m = counterTags * (minutesYear - 1)
)

type sizeRow struct {
	rows               int64
	reservedKB, dataKB int64
	indexKB, unusedKB  int64
	usedKB             int64 // data + index
}

func TestSizing(t *testing.T) {
	env := mstest.New(t)
	db := env.DB
	ctx, cancel := context.WithTimeout(context.Background(), 85*time.Minute)
	defer cancel()
	var out strings.Builder
	w := func(format string, a ...any) { fmt.Fprintf(&out, format+"\n", a...) }

	run := func(what, q string, args ...any) time.Duration {
		t0 := time.Now()
		if _, err := db.ExecContext(ctx, q, args...); err != nil {
			t.Fatalf("%s: %v", what, err)
		}
		d := time.Since(t0)
		t.Logf("%-46s %8.1fs", what, d.Seconds())
		return d
	}
	scalarS := func(q string) string {
		var s string
		if err := db.QueryRowContext(ctx, q).Scan(&s); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		return s
	}
	scalarI := func(q string) int64 {
		var n int64
		if err := db.QueryRowContext(ctx, q).Scan(&n); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		return n
	}

	version := strings.Fields(strings.SplitN(scalarS("SELECT @@VERSION"), "\n", 2)[0])
	edition := scalarS("SELECT CAST(SERVERPROPERTY('Edition') AS nvarchar(100)) + ' / ' + CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(50))")
	run("recovery simple", fmt.Sprintf("ALTER DATABASE [%s] SET RECOVERY SIMPLE", env.Name))

	// ---- seed: 1 site, 1 device, 28 tags -------------------------------------------------------
	run("seed site/device", `INSERT INTO dbo.site (id, name) VALUES ('s1', N'Site 1');
INSERT INTO dbo.device (id, site_id, name, template, unit_id, connection) VALUES ('mtr-1', 's1', N'Meter 1', 'pm5500', 1, N'tcp')`)
	var ins strings.Builder
	ins.WriteString("INSERT INTO dbo.tag (device_id, [key], unit, is_counter) VALUES ")
	for k := 1; k <= analogTags; k++ {
		fmt.Fprintf(&ins, "('mtr-1', 'a%02d', 'kW', 0),", k)
	}
	ins.WriteString("('mtr-1','e_imp','Wh',1),('mtr-1','e_exp','Wh',1),('mtr-1','q_imp','VARh',1),('mtr-1','q_exp','VARh',1)")
	run("seed tags", ins.String())
	tagID := map[string]int64{}
	rows, err := db.QueryContext(ctx, "SELECT [key], id FROM dbo.tag ORDER BY id")
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var k string
		var id int64
		if err := rows.Scan(&k, &id); err != nil {
			t.Fatal(err)
		}
		tagID[k] = id
	}
	_ = rows.Close()
	if len(tagID) != analogTags+counterTags {
		t.Fatalf("tags: %d", len(tagID))
	}

	// ---- generate ------------------------------------------------------------------------------
	run("minute table", fmt.Sprintf(`CREATE TABLE dbo.sz_n (i int NOT NULL PRIMARY KEY);
INSERT dbo.sz_n SELECT TOP (%d) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) - 1 FROM sys.all_columns a CROSS JOIN sys.all_columns b`, minutesYear))

	// Values are rounded to float32 and widened to float(53): a PM5500 serves float32 registers, so real
	// data has at most 24 significant mantissa bits (full-entropy doubles would be a pessimistic worst case).
	// Analog: diurnal sine + slow seasonal drift + noise; min/max around avg (n_total = 2 per bucket, so
	// the spread is realistic); 0.1 % of the buckets are comm_fail (NULL values, quality 2).
	const analogSQL = `INSERT INTO dbo.sample_1m (bucket, tag_id, [avg], [min], [max], n_good, n_total, quality)
SELECT DATEADD(minute, n.i, CAST('` + startUTC + `' AS datetime2(6))), @tag,
       CASE WHEN p.bad = 1 THEN NULL ELSE CAST(CAST(q.av AS real) AS float) END,
       CASE WHEN p.bad = 1 THEN NULL ELSE CAST(CAST(q.av - p.sc * 0.02 * p.r2 AS real) AS float) END,
       CASE WHEN p.bad = 1 THEN NULL ELSE CAST(CAST(q.av + p.sc * 0.02 * p.r3 AS real) AS float) END,
       CASE WHEN p.bad = 1 THEN 0 ELSE 2 END, 2, CASE WHEN p.bad = 1 THEN 2 ELSE 0 END
  FROM dbo.sz_n n
 CROSS APPLY (SELECT CAST(50 + 20 * @k AS float) AS sc,
                     CAST((CHECKSUM(n.i, @k, 1) & 0x7FFFFFFF) % 10000 AS float) / 10000.0 AS r1,
                     CAST((CHECKSUM(n.i, @k, 2) & 0x7FFFFFFF) % 10000 AS float) / 10000.0 AS r2,
                     CAST((CHECKSUM(n.i, @k, 3) & 0x7FFFFFFF) % 10000 AS float) / 10000.0 AS r3,
                     CASE WHEN (CHECKSUM(n.i, @k, 4) & 0x7FFFFFFF) % 1000 = 0 THEN 1 ELSE 0 END AS bad) p
 CROSS APPLY (SELECT p.sc * (1 + 0.35 * SIN(2 * PI() * (n.i % 1440) / 1440.0 - 0.3 * @k)
                               + 0.1 * SIN(2 * PI() * n.i / 525600.0) + 0.1 * (p.r1 - 0.5)) AS av) q
 ORDER BY n.i`
	var tAnalog time.Duration
	for k := 1; k <= analogTags; k++ {
		tAnalog += run(fmt.Sprintf("sample_1m tag a%02d", k), analogSQL, sql.Named("tag", tagID[fmt.Sprintf("a%02d", k)]), sql.Named("k", k))
	}
	// Counters: monotonically increasing raw Wh/VARh with a diurnal rate.
	const counterSQL = `INSERT INTO dbo.counter_reading ([time], tag_id, value, quality)
SELECT DATEADD(minute, x.i, CAST('` + startUTC + `' AS datetime2(6))), @tag,
       CAST(1000000 + SUM(x.inc) OVER (ORDER BY x.i ROWS UNBOUNDED PRECEDING) AS decimal(20, 0)), 0
  FROM (SELECT n.i, CAST(@base * (1 + 0.5 * SIN(2 * PI() * (n.i % 1440) / 1440.0 - 0.2 * @c))
                         + ((CHECKSUM(n.i, @c, 7) & 0x7FFFFFFF) % 40) AS bigint) AS inc
          FROM dbo.sz_n n) x
 ORDER BY x.i`
	const energySQL = `INSERT INTO dbo.energy_1m (bucket, tag_id, delta, span_minutes, status, prev_value, cur_value, prev_time, cur_time)
SELECT prev_time, tag_id, value - prev_value, 1, 0, prev_value, value, prev_time, [time]
  FROM (SELECT [time], tag_id, value,
               LAG(value) OVER (ORDER BY [time]) AS prev_value, LAG([time]) OVER (ORDER BY [time]) AS prev_time
          FROM dbo.counter_reading WHERE tag_id = @tag) x
 WHERE prev_value IS NOT NULL
 ORDER BY x.prev_time`
	for c, k := range []string{"e_imp", "e_exp", "q_imp", "q_exp"} {
		run("counter_reading "+k, counterSQL, sql.Named("tag", tagID[k]), sql.Named("c", c+1), sql.Named("base", []int{400, 40, 150, 20}[c]))
		run("energy_1m "+k, energySQL, sql.Named("tag", tagID[k]))
	}
	hour := "DATEADD(minute, (DATEDIFF(minute, CAST('" + startUTC + "' AS datetime2(6)), %s) / 60) * 60, CAST('" + startUTC + "' AS datetime2(6)))"
	day := "DATEADD(minute, (DATEDIFF(minute, CAST('" + startUTC + "' AS datetime2(6)), %s) / 1440) * 1440, CAST('" + startUTC + "' AS datetime2(6)))"
	for _, r := range []struct{ tbl, expr string }{{"sample_1h", hour}, {"sample_1d", day}} {
		b := fmt.Sprintf(r.expr, "bucket")
		run("rollup "+r.tbl, fmt.Sprintf(`INSERT INTO dbo.%s (bucket, tag_id, [avg], [min], [max], n_good, n_total, n_minutes)
SELECT %s, tag_id, SUM([avg] * n_good) / NULLIF(SUM(CAST(n_good AS float)), 0), MIN([min]), MAX([max]),
       SUM(CAST(n_good AS bigint)), SUM(CAST(n_total AS bigint)), COUNT_BIG(*)
  FROM dbo.sample_1m GROUP BY tag_id, %s ORDER BY tag_id, %s`, r.tbl, b, b, b))
	}
	for _, r := range []struct{ tbl, expr string }{{"energy_1h", hour}, {"energy_1d", day}} {
		b := fmt.Sprintf(r.expr, "bucket")
		run("rollup "+r.tbl, fmt.Sprintf(`INSERT INTO dbo.%s (bucket, tag_id, energy, n_ok, n_gap, n_reset, minutes)
SELECT %s, tag_id, SUM(CAST(delta AS decimal(38, 0))), SUM(CAST(CASE WHEN status = 0 THEN 1 ELSE 0 END AS bigint)),
       SUM(CAST(CASE WHEN status = 1 THEN 1 ELSE 0 END AS bigint)), SUM(CAST(CASE WHEN status = 2 THEN 1 ELSE 0 END AS bigint)),
       SUM(CAST(span_minutes AS bigint))
  FROM dbo.energy_1m GROUP BY tag_id, %s ORDER BY tag_id, %s`, r.tbl, b, b, b))
	}
	run("drop helper", "DROP TABLE dbo.sz_n")
	t.Logf("analog generation total %.0fs", tAnalog.Seconds())

	for tbl, want := range map[string]int64{"sample_1m": wantSample1m, "counter_reading": wantCounter, "energy_1m": wantEnergy1m,
		"sample_1h": analogTags * 8760, "sample_1d": analogTags * 365, "energy_1h": counterTags * 8760, "energy_1d": counterTags * 365} {
		if got := scalarI("SELECT COUNT_BIG(*) FROM dbo." + tbl); got != want {
			t.Fatalf("%s: %d rows, want %d", tbl, got, want)
		}
	}

	space := func(tbl string) sizeRow {
		rs, err := db.QueryContext(ctx, "EXEC sp_spaceused @objname = N'"+tbl+"', @updateusage = N'TRUE'")
		if err != nil {
			t.Fatalf("sp_spaceused %s: %v", tbl, err)
		}
		defer func() { _ = rs.Close() }()
		if !rs.Next() {
			t.Fatalf("sp_spaceused %s: no row (%v)", tbl, rs.Err())
		}
		var name, rowsS, res, data, idx, unused string
		if err := rs.Scan(&name, &rowsS, &res, &data, &idx, &unused); err != nil {
			t.Fatalf("sp_spaceused %s: %v", tbl, err)
		}
		kb := func(s string) int64 {
			n, err := strconv.ParseInt(strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(s), "KB")), 10, 64)
			if err != nil {
				t.Fatalf("sp_spaceused %s: bad size %q", tbl, s)
			}
			return n
		}
		n, _ := strconv.ParseInt(strings.TrimSpace(rowsS), 10, 64)
		r := sizeRow{rows: n, reservedKB: kb(res), dataKB: kb(data), indexKB: kb(idx), unusedKB: kb(unused)}
		r.usedKB = r.dataKB + r.indexKB
		return r
	}

	// ---- layouts of sample_1m and energy_1m -----------------------------------------------------
	type layout struct{ name, sample, energy string }
	type sized struct {
		l    layout
		s, e sizeRow
	}
	var sizes []sized
	measure := func(l layout) {
		sizes = append(sizes, sized{l, space(l.sample), space(l.energy)})
	}
	canonS, canonE := "dbo.sample_1m", "dbo.energy_1m"
	canon := layout{"(a) clustered PK + PAGE (as migrated)", canonS, canonE}
	measure(canon)

	// ROW compression for comparison with the plan's ROW estimates; PAGE is restored for the queries.
	for _, p := range []string{"sample_1m", "energy_1m"} {
		run("rebuild "+p+" ROW", "ALTER INDEX pk_"+p+" ON dbo."+p+" REBUILD WITH (DATA_COMPRESSION = ROW)")
	}
	measure(layout{"(a0) clustered PK + ROW (reference)", canonS, canonE})
	for _, p := range []string{"sample_1m", "energy_1m"} {
		run("rebuild "+p+" PAGE", "ALTER INDEX pk_"+p+" ON dbo."+p+" REBUILD WITH (DATA_COMPRESSION = PAGE)")
	}

	// The two columnstore layouts are loaded from the canonical tables, in key order, single threaded.
	mk := func(suffix string) {
		run("create sz_sample_1m_"+suffix, `CREATE TABLE dbo.sz_sample_1m_`+suffix+` (bucket datetime2(6) NOT NULL, tag_id int NOT NULL, [avg] float(53) NULL, [min] float(53) NULL, [max] float(53) NULL, n_good int NOT NULL, n_total int NOT NULL, quality smallint NOT NULL);
CREATE CLUSTERED COLUMNSTORE INDEX cci_sample_`+suffix+` ON dbo.sz_sample_1m_`+suffix)
		run("create sz_energy_1m_"+suffix, `CREATE TABLE dbo.sz_energy_1m_`+suffix+` (bucket datetime2(6) NOT NULL, tag_id int NOT NULL, delta decimal(20,0) NULL, span_minutes int NOT NULL, status smallint NOT NULL, prev_value decimal(20,0) NULL, cur_value decimal(20,0) NULL, prev_time datetime2(6) NULL, cur_time datetime2(6) NULL);
CREATE CLUSTERED COLUMNSTORE INDEX cci_energy_`+suffix+` ON dbo.sz_energy_1m_`+suffix)
		run("load sz_sample_1m_"+suffix, `INSERT INTO dbo.sz_sample_1m_`+suffix+` WITH (TABLOCK) SELECT bucket, tag_id, [avg], [min], [max], n_good, n_total, quality FROM dbo.sample_1m ORDER BY tag_id, bucket OPTION (MAXDOP 1)`)
		run("load sz_energy_1m_"+suffix, `INSERT INTO dbo.sz_energy_1m_`+suffix+` WITH (TABLOCK) SELECT bucket, tag_id, delta, span_minutes, status, prev_value, cur_value, prev_time, cur_time FROM dbo.energy_1m ORDER BY tag_id, bucket OPTION (MAXDOP 1)`)
		run("compress open rowgroups "+suffix, `ALTER INDEX cci_sample_`+suffix+` ON dbo.sz_sample_1m_`+suffix+` REORGANIZE WITH (COMPRESS_ALL_ROW_GROUPS = ON);
ALTER INDEX cci_energy_`+suffix+` ON dbo.sz_energy_1m_`+suffix+` REORGANIZE WITH (COMPRESS_ALL_ROW_GROUPS = ON)`)
	}
	mk("nc")
	mk("cci")
	cciOnly := layout{"(c) clustered columnstore only", "dbo.sz_sample_1m_cci", "dbo.sz_energy_1m_cci"}
	cciNC := layout{"(b) clustered columnstore + NC unique PK (PAGE)", "dbo.sz_sample_1m_nc", "dbo.sz_energy_1m_nc"}
	measure(cciOnly)
	run("NC unique PK index sample", "CREATE UNIQUE NONCLUSTERED INDEX ux_sample_nc ON dbo.sz_sample_1m_nc (tag_id, bucket) WITH (DATA_COMPRESSION = PAGE)")
	run("NC unique PK index energy", "CREATE UNIQUE NONCLUSTERED INDEX ux_energy_nc ON dbo.sz_energy_1m_nc (tag_id, bucket) WITH (DATA_COMPRESSION = PAGE)")
	measure(cciNC)
	// Best case: a rebuild after the load (a trickle-fed production CCI sits between "loaded" and "rebuilt").
	for _, l := range []struct{ suffix, name string }{{"nc", "(b)"}, {"cci", "(c)"}} {
		run("rebuild CCI "+l.suffix, `ALTER INDEX cci_sample_`+l.suffix+` ON dbo.sz_sample_1m_`+l.suffix+` REBUILD; ALTER INDEX cci_energy_`+l.suffix+` ON dbo.sz_energy_1m_`+l.suffix+` REBUILD`)
	}
	rebuiltC := sized{layout{"(c) after CCI REBUILD", cciOnly.sample, cciOnly.energy}, space(cciOnly.sample), space(cciOnly.energy)}
	rebuiltB := sized{layout{"(b) after CCI REBUILD", cciNC.sample, cciNC.energy}, space(cciNC.sample), space(cciNC.energy)}
	sizes = append(sizes, rebuiltB, rebuiltC)

	// reference sizes of the other tables, all PAGE as migrated
	other := map[string]sizeRow{}
	for _, tbl := range []string{"dbo.counter_reading", "dbo.sample_1h", "dbo.sample_1d", "dbo.energy_1h", "dbo.energy_1d"} {
		other[tbl] = space(tbl)
	}

	// ---- queries --------------------------------------------------------------------------------
	type timing struct {
		name       string
		cold, warm time.Duration
		rows       int
	}
	timeQ := func(name, q string, args ...any) timing {
		consume := func() int {
			rs, err := db.QueryContext(ctx, q, args...)
			if err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			defer func() { _ = rs.Close() }()
			cols, _ := rs.Columns()
			dest := make([]any, len(cols))
			for i := range dest {
				dest[i] = new(any)
			}
			n := 0
			for rs.Next() {
				if err := rs.Scan(dest...); err != nil {
					t.Fatalf("%s: %v", name, err)
				}
				n++
			}
			if err := rs.Err(); err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			return n
		}
		if _, err := db.ExecContext(ctx, "CHECKPOINT; DBCC DROPCLEANBUFFERS WITH NO_INFOMSGS"); err != nil {
			t.Fatalf("drop buffers: %v", err)
		}
		t0 := time.Now()
		n := consume()
		cold := time.Since(t0)
		var warm []time.Duration
		for i := 0; i < 5; i++ {
			t0 = time.Now()
			consume()
			warm = append(warm, time.Since(t0))
		}
		sort.Slice(warm, func(i, j int) bool { return warm[i] < warm[j] })
		return timing{name, cold, warm[2], n}
	}
	monthFrom, monthTo := "2026-02-28T19:00:00", "2026-03-31T19:00:00" // Karachi March 2026
	yearFrom, yearTo := startUTC, "2026-12-31T19:00:00"
	a1 := tagID["a01"]
	pf := sql.Named("from", monthFrom)
	pt := sql.Named("to", monthTo)
	rpt := []timing{
		timeQ("daily energy, 1 meter (4 tags), 1 year: rpt.energy_daily",
			`SELECT local_date, tag_key, energy_kwh, energy_kvarh, complete FROM rpt.energy_daily WHERE device_id = 'mtr-1' AND local_date >= '2026-01-01' AND local_date < '2027-01-01' ORDER BY tag_key, local_date`),
		timeQ("hourly trend, 1 tag, 1 month: rpt.sample_hourly",
			`SELECT hour_local, [avg], [min], [max] FROM rpt.sample_hourly WHERE tag_id = @t AND hour_utc >= CAST(@from AS datetime2(6)) AND hour_utc < CAST(@to AS datetime2(6)) ORDER BY hour_utc`,
			sql.Named("t", a1), pf, pt),
		timeQ("daily averages, all 24 tags, 1 month: rpt.sample_daily",
			`SELECT tag_key, local_date, [avg], [min], [max] FROM rpt.sample_daily WHERE device_id = 'mtr-1' AND local_date >= '2026-03-01' AND local_date < '2026-04-01' ORDER BY tag_key, local_date`),
	}
	// The same three questions answered from sample_1m / energy_1m directly (what a backfill or an ad hoc
	// query without rollups would do), per layout. These are the queries the layout choice can change.
	counters := fmt.Sprintf("%d,%d,%d,%d", tagID["e_imp"], tagID["e_exp"], tagID["q_imp"], tagID["q_exp"])
	rawTimings := map[string][]timing{}
	for _, l := range []layout{canon, cciNC, cciOnly} {
		rawTimings[l.name] = []timing{
			timeQ("daily energy 1 meter 1 year from energy_1m",
				`SELECT tag_id, CAST(DATEADD(hour, 5, bucket) AS date) AS d, SUM(delta) FROM `+l.energy+` WHERE tag_id IN (`+counters+`) AND bucket >= CAST(@y0 AS datetime2(6)) AND bucket < CAST(@y1 AS datetime2(6)) GROUP BY tag_id, CAST(DATEADD(hour, 5, bucket) AS date)`,
				sql.Named("y0", yearFrom), sql.Named("y1", yearTo)),
			timeQ("hourly trend 1 tag 1 month from sample_1m",
				`SELECT DATEADD(hour, DATEDIFF(hour, '19000101', bucket), '19000101') AS h, SUM([avg] * n_good) / NULLIF(SUM(CAST(n_good AS float)), 0), MIN([min]), MAX([max]) FROM `+l.sample+` WHERE tag_id = @t AND bucket >= CAST(@from AS datetime2(6)) AND bucket < CAST(@to AS datetime2(6)) GROUP BY DATEADD(hour, DATEDIFF(hour, '19000101', bucket), '19000101')`,
				sql.Named("t", a1), pf, pt),
			timeQ("daily averages all tags 1 month from sample_1m",
				`SELECT tag_id, CAST(DATEADD(hour, 5, bucket) AS date) AS d, SUM([avg] * n_good) / NULLIF(SUM(CAST(n_good AS float)), 0), MIN([min]), MAX([max]) FROM `+l.sample+` WHERE bucket >= CAST(@from AS datetime2(6)) AND bucket < CAST(@to AS datetime2(6)) GROUP BY tag_id, CAST(DATEADD(hour, 5, bucket) AS date)`,
				pf, pt),
		}
	}

	// ---- report ---------------------------------------------------------------------------------
	mb := func(kb int64) string { return fmt.Sprintf("%.1f", float64(kb)/1024) }
	bpr := func(kb, rows int64) string { return fmt.Sprintf("%.1f", float64(kb)*1024/float64(rows)) }
	ms := func(d time.Duration) string { return fmt.Sprintf("%.0f", float64(d.Microseconds())/1000) }
	w("## SQL Server sizing (task H8): %s", strings.Join(version[:min(len(version), 5)], " "))
	w("")
	w("`%s`. One synthetic meter-year, **measured in full, not extrapolated**: 24 analog tags in `sample_1m` (%d rows), 4 counters in `counter_reading` (%d) and `energy_1m` (%d), rollups `sample_1h` %d, `sample_1d`, `energy_1h`, `energy_1d`. Sizes are `sp_spaceused` (data + index_size, KB converted to MB; `bytes/row` = used / rows).",
		edition, wantSample1m, wantCounter, wantEnergy1m, analogTags*8760)
	w("")
	w("### sample_1m and energy_1m by layout (MB per meter-year)")
	w("")
	w("| Layout | sample_1m data | sample_1m index | **sample_1m total** | B/row | energy_1m data | energy_1m index | **energy_1m total** | B/row |")
	w("|---|---:|---:|---:|---:|---:|---:|---:|---:|")
	for _, s := range sizes {
		w("| %s | %s | %s | **%s** | %s | %s | %s | **%s** | %s |", s.l.name, mb(s.s.dataKB), mb(s.s.indexKB), mb(s.s.usedKB), bpr(s.s.usedKB, s.s.rows),
			mb(s.e.dataKB), mb(s.e.indexKB), mb(s.e.usedKB), bpr(s.e.usedKB, s.e.rows))
	}
	w("")
	w("Columnstore rows without the rebuild line are as loaded (one ordered `INSERT ... WITH (TABLOCK)`, then `REORGANIZE ... COMPRESS_ALL_ROW_GROUPS`). A trickle-fed production CCI lands between that and the rebuilt figure.")
	w("")
	w("### other tables (PAGE, as migrated)")
	w("")
	w("| Table | rows | data | index | total MB |")
	w("|---|---:|---:|---:|---:|")
	var names []string
	for k := range other {
		names = append(names, k)
	}
	sort.Strings(names)
	var rollKB int64
	for _, k := range names {
		o := other[k]
		w("| %s | %d | %s | %s | %s |", k, o.rows, mb(o.dataKB), mb(o.indexKB), mb(o.usedKB))
		if k != "dbo.counter_reading" {
			rollKB += o.usedKB
		}
	}
	w("")
	canonRow := sizes[0]
	w("Rule-of-thumb inputs (PAGE, per meter-year): `sample_1m` %s MB; `energy_1m` + `counter_reading` + rollups %s MB.",
		mb(canonRow.s.usedKB), mb(canonRow.e.usedKB+other["dbo.counter_reading"].usedKB+rollKB))
	w("")
	w("### report query timings (median of 5 warm runs; cold = after `CHECKPOINT` + `DBCC DROPCLEANBUFFERS`)")
	w("")
	w("| Query on rpt views (rollup tables, layout independent) | rows | cold ms | warm ms |")
	w("|---|---:|---:|---:|")
	for _, q := range rpt {
		w("| %s | %d | %s | %s |", q.name, q.rows, ms(q.cold), ms(q.warm))
	}
	w("")
	w("| Same question straight from sample_1m / energy_1m | layout | rows | cold ms | warm ms |")
	w("|---|---|---:|---:|---:|")
	for _, l := range []layout{canon, cciNC, cciOnly} {
		for _, q := range rawTimings[l.name] {
			w("| %s | %s | %d | %s | %s |", q.name, l.name, q.rows, ms(q.cold), ms(q.warm))
		}
	}
	w("")

	md := out.String()
	t.Log("\n" + md)
	fmt.Println(md)
	if p := os.Getenv("GITHUB_STEP_SUMMARY"); p != "" {
		f, err := os.OpenFile(p, os.O_APPEND|os.O_WRONLY|os.O_CREATE, 0o644)
		if err != nil {
			t.Fatalf("job summary: %v", err)
		}
		defer func() { _ = f.Close() }()
		if _, err := f.WriteString(md + "\n"); err != nil {
			t.Fatalf("job summary: %v", err)
		}
	}
}
