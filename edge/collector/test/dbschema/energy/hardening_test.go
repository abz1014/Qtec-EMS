package energy_test

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

func (e *env) dump() string {
	var s string
	e.one(&s, `SELECT coalesce(md5(string_agg(t::text, '|' ORDER BY tag_id, bucket)), '') FROM energy_1m t`)
	var u string
	e.one(&u, `SELECT coalesce(md5(string_agg(t::text, '|' ORDER BY tag_id, prev_time)), '') FROM energy_unallocated t`)
	return s + u
}

// (a) overlapping concurrent runs: no deadlock, result equals a sequential run.
func TestConcurrentOverlappingRuns(t *testing.T) {
	e := newEnv(t)
	b := time.Date(2025, 3, 10, 10, 0, 0, 0, karachi)
	for i := 0; i < 20; i++ {
		tag := e.tag(fmt.Sprintf("c%d", i), `{}`)
		e.exec(`INSERT INTO counter_reading(time,tag_id,value,quality)
		  SELECT g, $1, 1000 + 10*extract(epoch FROM g - $2::timestamptz)::bigint/60, 0
		    FROM generate_series($2::timestamptz, $2::timestamptz + interval '4 hours', interval '1 minute') g`, tag, b)
	}
	w1f, w1t := b, b.Add(4*time.Hour)
	w2f, w2t := b.Add(2*time.Hour), b.Add(4*time.Hour-7*time.Minute)

	var wg sync.WaitGroup
	errs := make(chan error, 64)
	worker := func(f, to time.Time) {
		defer wg.Done()
		c, err := pgx.Connect(e.ctx, e.conn.Config().ConnString())
		if err != nil {
			errs <- err
			return
		}
		defer func() { _ = c.Close(context.Background()) }()
		for i := 0; i < 20; i++ {
			if _, err := c.Exec(e.ctx, `SELECT ems_compute_energy($1,$2)`, f, to); err != nil {
				errs <- err
				return
			}
		}
	}
	wg.Add(2)
	go worker(w1f, w1t)
	go worker(w2f, w2t)
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatalf("concurrent run failed: %v", err)
	}
	got := e.dump()
	e.exec(`DELETE FROM energy_1m`)
	e.compute(w1f, w1t)
	e.compute(w2f, w2t)
	if want := e.dump(); got != want || got == "" {
		t.Fatalf("concurrent result %s != sequential %s", got, want)
	}
}

// (b) non-numeric modulus does not abort the function.
func TestNonNumericModulusIsReset(t *testing.T) {
	e := newEnv(t)
	b := time.Date(2025, 3, 10, 10, 0, 0, 0, karachi)
	bad := e.tag("bad", `{"rollover_modulus": "abc"}`)
	good := e.tag("good", `{"rollover_modulus": 1000000}`)
	for _, tag := range []int{bad, good} {
		e.reading(tag, b, 0, 999990)
		e.reading(tag, b, time.Minute, 10)
	}
	e.compute(b, b.Add(time.Hour))
	if rs := e.rows(bad); len(rs) != 1 || rs[0].Status != 2 || rs[0].Delta != nil {
		t.Fatalf("bad rows %+v", rs)
	}
	if rs := e.rows(good); len(rs) != 1 || rs[0].Status != 3 || !deltaIs(rs[0], "20") {
		t.Fatalf("good rows %+v", rs)
	}
}

// (c) nonsense moduli are resets; a valid one still rolls over.
func TestNonsenseModulus(t *testing.T) {
	e := newEnv(t)
	b := time.Date(2025, 3, 10, 10, 0, 0, 0, karachi)
	cases := []struct {
		name, meta string
		prev, cur  int64
		status     int
		delta      string
	}{
		{"zero", `{"rollover_modulus": 0}`, 999990, 10, 2, ""},
		{"negstr", `{"rollover_modulus": "-5"}`, 999990, 10, 2, ""},
		{"float", `{"rollover_modulus": 1.5}`, 999990, 10, 2, ""},
		{"smaller", `{"rollover_modulus": 100}`, 999990, 10, 2, ""},
		{"smalldrop", `{"rollover_modulus": 1000000}`, 1000, 600, 2, ""},
		{"valid", `{"rollover_modulus": 1000000}`, 999990, 10, 3, "20"},
		{"validstr", `{"rollover_modulus": "1000000"}`, 999990, 10, 3, "20"},
	}
	ids := make([]int, len(cases))
	for i, c := range cases {
		ids[i] = e.tag(c.name, c.meta)
		e.reading(ids[i], b, 0, c.prev)
		e.reading(ids[i], b, time.Minute, c.cur)
	}
	e.compute(b, b.Add(time.Hour))
	for i, c := range cases {
		rs := e.rows(ids[i])
		if len(rs) != 1 || rs[0].Status != c.status || !deltaIs(rs[0], c.delta) {
			t.Fatalf("%s: rows %+v want status %d delta %q", c.name, rs, c.status, c.delta)
		}
	}
	var neg int
	e.one(&neg, `SELECT count(*) FROM energy_1m WHERE delta < 0`)
	if neg != 0 {
		t.Fatalf("%d negative deltas", neg)
	}
}

// (d) stale rows disappear when no good reading is left in the window.
func TestStaleRowsRemovedWhenWindowEmpty(t *testing.T) {
	e := newEnv(t)
	b := time.Date(2025, 3, 10, 10, 0, 0, 0, karachi)
	tag := e.tag("energy_wh", `{}`)
	other := e.tag("other", `{}`)
	seed := e.tag("seeded", `{}`)
	e.reading(seed, b, -5*time.Minute, 50) // seed before the window
	for _, tg := range []int{tag, other, seed} {
		for m := 0; m < 6; m++ {
			e.reading(tg, b, time.Duration(m)*time.Minute+10*time.Second, int64(100+m*10))
		}
	}
	e.compute(b, b.Add(time.Hour))
	if n := len(e.rows(tag)); n != 5 {
		t.Fatalf("initial rows %d", n)
	}
	seedBefore := e.rows(seed)
	// the seeded tag keeps its readings; the other two lose theirs (flagged bad)
	e.exec(`UPDATE counter_reading SET quality = 3 WHERE tag_id = ANY($1) AND time >= $2`, []int{tag, other}, b)
	e.compute(b, b.Add(time.Hour))
	if n := len(e.rows(tag)) + len(e.rows(other)); n != 0 {
		t.Fatalf("stale rows left: %d", n)
	}
	after := e.rows(seed)
	if len(after) != len(seedBefore) || !after[0].Bucket.Equal(b.Add(-5*time.Minute)) {
		t.Fatalf("seeded tag rows changed: %+v -> %+v", seedBefore, after)
	}
}

// (f) 0006 down/up round trip restores the 0003 function and re-applies cleanly.
func TestHardeningDownUp(t *testing.T) {
	e := newEnv(t)
	def := func() (s string) {
		e.one(&s, `SELECT pg_get_functiondef('ems_compute_energy(timestamptz,timestamptz)'::regprocedure)`)
		return s
	}
	up := def()
	pgtest.DownFrom(e.ctx, t, e.conn, 6)
	var hasLock bool
	e.one(&hasLock, `SELECT pg_get_functiondef('ems_compute_energy(timestamptz,timestamptz)'::regprocedure) LIKE '%advisory%'`)
	if hasLock {
		t.Fatal("down did not restore the 0003 body")
	}
	pgtest.UpFrom(e.ctx, t, e.conn, 6)
	if got := def(); got != up {
		t.Fatal("function differs after down/up")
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
