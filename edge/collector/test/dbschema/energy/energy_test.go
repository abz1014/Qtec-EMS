// Package energy tests db/migrations/0003 (interval energy from raw counters).
// Skipped unless EMS_TEST_DSN is set.
package energy_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

type env struct {
	t    *testing.T
	ctx  context.Context
	conn *pgx.Conn
}

func newEnv(t *testing.T) *env {
	t.Helper()
	dsn := pgtest.New(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	t.Cleanup(cancel)
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close(context.Background()) })
	e := &env{t: t, ctx: ctx, conn: conn}
	// pause every background job so only explicit calls change data
	e.exec(`SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000`)
	e.exec(`INSERT INTO site(id,name) VALUES ('s1','S1')`)
	e.exec(`INSERT INTO device(id,site_id,name,template,unit_id,connection) VALUES ('d1','s1','D1','t',1,'c')`)
	return e
}

func (e *env) exec(sql string, args ...any) {
	e.t.Helper()
	if _, err := e.conn.Exec(e.ctx, sql, args...); err != nil {
		e.t.Fatalf("%s: %v", sql, err)
	}
}

func (e *env) one(dst any, sql string, args ...any) {
	e.t.Helper()
	if err := e.conn.QueryRow(e.ctx, sql, args...).Scan(dst); err != nil {
		e.t.Fatalf("%s: %v", sql, err)
	}
}

func (e *env) tag(key string, meta string) int {
	var id int
	e.one(&id, `INSERT INTO tag(device_id,key,is_counter,meta) VALUES ('d1',$1,true,$2::jsonb) RETURNING id`, key, meta)
	return id
}

// reading inserts a good counter reading at base + offset.
func (e *env) reading(tag int, base time.Time, off time.Duration, v int64) {
	e.exec(`INSERT INTO counter_reading(time,tag_id,value,quality) VALUES ($1,$2,$3,0)`, base.Add(off), tag, v)
}

func (e *env) compute(from, to time.Time) {
	e.exec(`SELECT ems_compute_energy($1,$2)`, from, to)
}

type row struct {
	Bucket time.Time
	Delta  *string
	Span   int
	Status int
}

func (e *env) rows(tag int) []row {
	e.t.Helper()
	rs, err := e.conn.Query(e.ctx, `SELECT bucket, delta::text, span_minutes, status FROM energy_1m WHERE tag_id=$1 ORDER BY bucket`, tag)
	if err != nil {
		e.t.Fatal(err)
	}
	defer rs.Close()
	var out []row
	for rs.Next() {
		var r row
		if err := rs.Scan(&r.Bucket, &r.Delta, &r.Span, &r.Status); err != nil {
			e.t.Fatal(err)
		}
		out = append(out, r)
	}
	if err := rs.Err(); err != nil {
		e.t.Fatal(err)
	}
	return out
}

func deltaIs(r row, want string) bool {
	if want == "" {
		return r.Delta == nil
	}
	return r.Delta != nil && *r.Delta == want
}

var karachi = time.FixedZone("PKT", 5*3600)

func TestDailyEnergyEqualsCounterDelta(t *testing.T) {
	e := newEnv(t)
	tag := e.tag("energy_wh", `{}`)
	d0 := time.Date(2025, 3, 10, 0, 0, 0, 0, karachi)
	d1 := d0.Add(24 * time.Hour)
	// one reading per minute from d0-2h to d1+2h, strictly increasing random steps (>=2);
	// every 7th minute gets a second reading 30 s later (value+1) which then wins the slot.
	e.exec(`
INSERT INTO counter_reading(time,tag_id,value,quality)
SELECT t, $3, 5000000 + sum(step) OVER (ORDER BY t), 0 FROM (
  SELECT g AS t, 2 + floor(random()*200)::int AS step FROM generate_series($1::timestamptz, $2::timestamptz, interval '1 minute') g) s`,
		d0.Add(-2*time.Hour), d1.Add(2*time.Hour), tag)
	e.exec(`
INSERT INTO counter_reading(time,tag_id,value,quality)
SELECT time + interval '30 seconds', tag_id, value + 1, 0 FROM counter_reading
 WHERE tag_id=$1 AND (extract(epoch FROM time)::bigint/60) % 7 = 0`, tag)

	e.compute(d0.Add(-2*time.Hour), d1.Add(2*time.Hour))

	lastIn := func(slotStart time.Time) string {
		var v string
		e.one(&v, `SELECT value::text FROM counter_reading WHERE tag_id=$1 AND time < $2 ORDER BY time DESC LIMIT 1`,
			tag, slotStart.Add(time.Minute))
		return v
	}
	var want string
	e.one(&want, `SELECT ($1::numeric - $2::numeric)::text`, lastIn(d1), lastIn(d0))

	var got string
	e.one(&got, `SELECT sum(delta)::text FROM energy_1m WHERE tag_id=$1 AND bucket >= $2 AND bucket < $3`, tag, d0, d1)
	if got != want {
		t.Fatalf("sum of intervals %s != counter delta %s", got, want)
	}
	e.exec(`CALL refresh_continuous_aggregate('energy_1d', $1::timestamptz, $2::timestamptz)`, d0.Add(-24*time.Hour), d1.Add(48*time.Hour))
	e.exec(`CALL refresh_continuous_aggregate('energy_1h', $1::timestamptz, $2::timestamptz)`, d0.Add(-24*time.Hour), d1.Add(48*time.Hour))
	var dayE string
	var nOK, nGap, nReset int
	e.one(&dayE, `SELECT energy::text FROM energy_1d WHERE tag_id=$1 AND bucket=$2`, tag, d0)
	if dayE != want {
		t.Fatalf("energy_1d %s != counter delta %s", dayE, want)
	}
	e.one(&nOK, `SELECT n_ok FROM energy_1d WHERE tag_id=$1 AND bucket=$2`, tag, d0)
	e.one(&nGap, `SELECT n_gap FROM energy_1d WHERE tag_id=$1 AND bucket=$2`, tag, d0)
	e.one(&nReset, `SELECT n_reset FROM energy_1d WHERE tag_id=$1 AND bucket=$2`, tag, d0)
	if nOK != 1440 || nGap != 0 || nReset != 0 {
		t.Fatalf("day counts ok=%d gap=%d reset=%d", nOK, nGap, nReset)
	}
	var hourSum string
	e.one(&hourSum, `SELECT sum(energy)::text FROM energy_1h WHERE tag_id=$1 AND bucket >= $2 AND bucket < $3`, tag, d0, d1)
	if hourSum != want {
		t.Fatalf("energy_1h sum %s != %s", hourSum, want)
	}
}

func TestResetIsFlaggedNotSpike(t *testing.T) {
	e := newEnv(t)
	tag := e.tag("energy_wh", `{}`)
	b := time.Date(2025, 3, 10, 10, 0, 0, 0, karachi)
	for i, v := range []int64{1000, 1010, 5, 15} {
		e.reading(tag, b, time.Duration(i)*time.Minute+5*time.Second, v)
	}
	e.compute(b, b.Add(time.Hour))
	rs := e.rows(tag)
	if len(rs) != 3 {
		t.Fatalf("rows %+v", rs)
	}
	want := []struct {
		d string
		s int
	}{{"10", 0}, {"", 2}, {"10", 0}}
	for i, w := range want {
		if !deltaIs(rs[i], w.d) || rs[i].Status != w.s || rs[i].Span != 1 {
			t.Fatalf("row %d = %+v want delta %q status %d", i, rs[i], w.d, w.s)
		}
	}
	e.exec(`CALL refresh_continuous_aggregate('energy_1h', $1::timestamptz, $2::timestamptz)`, b.Add(-time.Hour), b.Add(2*time.Hour))
	var energy string
	var nReset int
	e.one(&energy, `SELECT energy::text FROM energy_1h WHERE tag_id=$1`, tag)
	e.one(&nReset, `SELECT n_reset FROM energy_1h WHERE tag_id=$1`, tag)
	if energy != "20" || nReset != 1 {
		t.Fatalf("hour energy %s n_reset %d", energy, nReset)
	}
}

func fillMinutes(e *env, tag int, b time.Time, mins []int) {
	for _, m := range mins {
		e.reading(tag, b, time.Duration(m)*time.Minute+10*time.Second, int64(1000+m*10))
	}
}

func TestGapSingleRowAndBackfill(t *testing.T) {
	e := newEnv(t)
	tag := e.tag("energy_wh", `{}`)
	b := time.Date(2025, 3, 10, 10, 0, 0, 0, karachi)
	fillMinutes(e, tag, b, []int{0, 1, 2, 3, 7, 8, 9})
	e.compute(b, b.Add(time.Hour))
	rs := e.rows(tag)
	if len(rs) != 6 {
		t.Fatalf("rows %+v", rs)
	}
	g := rs[3]
	if g.Status != 1 || g.Span != 4 || !deltaIs(g, "40") || !g.Bucket.Equal(b.Add(3*time.Minute)) {
		t.Fatalf("gap row %+v", g)
	}
	e.exec(`CALL refresh_continuous_aggregate('energy_1h', $1::timestamptz, $2::timestamptz)`, b.Add(-time.Hour), b.Add(2*time.Hour))
	var nGap, nOK int
	var minutes int64
	e.one(&nGap, `SELECT n_gap FROM energy_1h WHERE tag_id=$1`, tag)
	e.one(&nOK, `SELECT n_ok FROM energy_1h WHERE tag_id=$1`, tag)
	e.one(&minutes, `SELECT minutes FROM energy_1h WHERE tag_id=$1`, tag)
	if nGap != 1 || nOK != 5 || minutes != 9 {
		t.Fatalf("n_gap=%d n_ok=%d minutes=%d", nGap, nOK, minutes)
	}

	// back-insert the missing readings and recompute: the stale gap row must go away
	fillMinutes(e, tag, b, []int{4, 5, 6})
	e.compute(b, b.Add(time.Hour))
	rs = e.rows(tag)
	if len(rs) != 9 {
		t.Fatalf("after backfill rows %+v", rs)
	}
	for i, r := range rs {
		if r.Status != 0 || r.Span != 1 || !deltaIs(r, "10") {
			t.Fatalf("row %d = %+v", i, r)
		}
	}
}

func TestBadQualityIgnored(t *testing.T) {
	e := newEnv(t)
	tag := e.tag("energy_wh", `{}`)
	b := time.Date(2025, 3, 10, 10, 0, 0, 0, karachi)
	e.reading(tag, b, 0, 100)
	e.exec(`INSERT INTO counter_reading(time,tag_id,value,quality) VALUES ($1,$2,NULL,2)`, b.Add(time.Minute), tag)
	e.exec(`INSERT INTO counter_reading(time,tag_id,value,quality) VALUES ($1,$2,NULL,3)`, b.Add(2*time.Minute), tag)
	e.exec(`INSERT INTO counter_reading(time,tag_id,value,quality) VALUES ($1,$2,999999,3)`, b.Add(3*time.Minute), tag)
	e.reading(tag, b, 4*time.Minute, 140)
	e.compute(b, b.Add(time.Hour))
	rs := e.rows(tag)
	if len(rs) != 1 || rs[0].Status != 1 || rs[0].Span != 4 || !deltaIs(rs[0], "40") {
		t.Fatalf("rows %+v", rs)
	}
}

func TestIdempotent(t *testing.T) {
	e := newEnv(t)
	tag := e.tag("energy_wh", `{}`)
	b := time.Date(2025, 3, 10, 10, 0, 0, 0, karachi)
	fillMinutes(e, tag, b, []int{0, 1, 2, 5, 6, 7})
	e.reading(tag, b, 8*time.Minute, 3) // reset
	sum := func() string {
		var s string
		e.one(&s, `SELECT md5(string_agg(t::text, '|' ORDER BY tag_id, bucket)) FROM energy_1m t`)
		return s
	}
	e.compute(b, b.Add(time.Hour))
	first := sum()
	e.compute(b, b.Add(time.Hour))
	if got := sum(); got != first {
		t.Fatalf("checksum changed %s -> %s", first, got)
	}
	// a window starting mid-table must not change what is already there
	e.compute(b.Add(3*time.Minute), b.Add(time.Hour))
	if got := sum(); got != first {
		t.Fatalf("partial window changed table: %s -> %s", first, got)
	}
}

func TestRollover(t *testing.T) {
	e := newEnv(t)
	tag := e.tag("energy_wh", `{"rollover_modulus": 1000000}`)
	b := time.Date(2025, 3, 10, 10, 0, 0, 0, karachi)
	e.reading(tag, b, 0, 999990)
	e.reading(tag, b, time.Minute, 10)
	e.compute(b, b.Add(time.Hour))
	rs := e.rows(tag)
	if len(rs) != 1 || rs[0].Status != 3 || !deltaIs(rs[0], "20") {
		t.Fatalf("rows %+v", rs)
	}
}

func TestUpDownUp(t *testing.T) {
	e := newEnv(t)
	dir, err := pgtest.FindMigrationsDir()
	if err != nil {
		t.Fatal(err)
	}
	run := func(name string) {
		sql, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := e.conn.Exec(e.ctx, string(sql)); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
	}
	present := func() (n int) {
		e.one(&n, `SELECT (to_regclass('energy_1m') IS NOT NULL)::int + (to_regclass('energy_1h') IS NOT NULL)::int
		  + (to_regclass('energy_1d') IS NOT NULL)::int + (to_regproc('ems_compute_energy') IS NOT NULL)::int
		  + (SELECT count(*)::int FROM timescaledb_information.jobs WHERE proc_name LIKE 'ems_energy%')`)
		return n
	}
	if present() != 6 {
		t.Fatalf("up did not create everything: %d", present())
	}
	run("0003_interval_energy.down.sql")
	if present() != 0 {
		t.Fatalf("down left objects: %d", present())
	}
	var nCol int
	e.one(&nCol, `SELECT count(*) FROM timescaledb_information.jobs WHERE hypertable_name IN ('counter_reading','energy_1m')`)
	if nCol != 0 {
		t.Fatalf("down left %d policies", nCol)
	}
	run("0003_interval_energy.up.sql")
	if present() != 6 {
		t.Fatalf("second up incomplete: %d", present())
	}
	tag := e.tag("energy_wh", `{}`)
	b := time.Date(2025, 3, 10, 10, 0, 0, 0, karachi)
	e.reading(tag, b, 0, 1)
	e.reading(tag, b, time.Minute, 2)
	e.compute(b, b.Add(time.Hour))
	if rs := e.rows(tag); len(rs) != 1 {
		t.Fatalf("rows %+v", rs)
	}
}
