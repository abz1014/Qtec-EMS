package pgtest_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

func TestWithDatabase(t *testing.T) {
	got, err := pgtest.WithDatabase("postgres://u:p@localhost:5432/postgres?sslmode=disable", "ems_it_ab")
	if err != nil {
		t.Fatal(err)
	}
	if got != "postgres://u:p@localhost:5432/ems_it_ab?sslmode=disable" {
		t.Fatalf("got %q", got)
	}
	got, err = pgtest.WithDatabase("host=localhost user=u dbname=postgres", "ems_it_ab")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(got, " dbname=ems_it_ab") {
		t.Fatalf("got %q", got)
	}
}

func TestFindMigrationsDir(t *testing.T) {
	dir, err := pgtest.FindMigrationsDir()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(strings.ReplaceAll(dir, "\\", "/"), "db/migrations") {
		t.Fatalf("dir %q", dir)
	}
}

// TestSchema exercises the migrated schema; it needs EMS_TEST_DSN (skips otherwise).
func TestSchema(t *testing.T) {
	dsn := pgtest.New(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close(context.Background()) }()

	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := conn.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	mustExec(`INSERT INTO site(id,name) VALUES ('s','S')`)
	mustExec(`INSERT INTO device(id,site_id,name,template,unit_id,connection) VALUES ('d','s','D','t',1,'c')`)
	mustExec(`INSERT INTO tag(device_id,key,is_counter) VALUES ('d','e',true)`)

	// Event idempotency on (id, time).
	id := uuid.New().String()
	ts := time.Now().UTC().Truncate(time.Millisecond)
	for i := 0; i < 2; i++ {
		mustExec(`INSERT INTO event(id,time,kind) VALUES ($1,$2,'x') ON CONFLICT (id,time) DO NOTHING`, id, ts)
	}
	var n int
	if err := conn.QueryRow(ctx, `SELECT count(*) FROM event`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("event rows = %d, err %v; want 1", n, err)
	}

	// quality=1 (stale) must be rejected by the CHECK constraints.
	if _, err := conn.Exec(ctx, `INSERT INTO sample(time,tag_id,value,quality) SELECT now(),id,1,1 FROM tag`); err == nil {
		t.Fatal("quality=1 insert into sample succeeded")
	}
	if _, err := conn.Exec(ctx, `INSERT INTO counter_reading(time,tag_id,value,quality) SELECT now(),id,1,1 FROM tag`); err == nil {
		t.Fatal("quality=1 insert into counter_reading succeeded")
	}

	// NULL counter value with comm_fail is accepted.
	mustExec(`INSERT INTO counter_reading(time,tag_id,value,quality) SELECT now(),id,NULL,2 FROM tag`)

	rows, err := conn.Query(ctx, `SELECT hypertable_name FROM timescaledb_information.hypertables ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			t.Fatal(err)
		}
		got = append(got, s)
	}
	rows.Close()
	// Later migrations add more hypertables; the 0001 ones must exist.
	have := "," + strings.Join(got, ",") + ","
	for _, want := range []string{"counter_reading", "event", "sample"} {
		if !strings.Contains(have, ","+want+",") {
			t.Fatalf("hypertables = %v, missing %s", got, want)
		}
	}
}

// TestDownUpWithRefreshJobs rolls back and re-applies migrations from 0002
// while the sample table holds data, so the continuous-aggregate refresh jobs
// that the re-created policies schedule have work to do. Without pausing jobs
// after each migration file, a refresh runs while a later file GRANTs on the
// same views and fails at random with "tuple concurrently updated".
func TestDownUpWithRefreshJobs(t *testing.T) {
	dsn := pgtest.New(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close(context.Background()) }()
	for _, q := range []string{
		`INSERT INTO site(id,name) VALUES ('s','S')`,
		`INSERT INTO device(id,site_id,name,template,unit_id,connection) VALUES ('d','s','D','t',1,'c')`,
		`INSERT INTO tag(device_id,key,is_counter) VALUES ('d','e',false)`,
		`INSERT INTO sample(time,tag_id,value,quality)
		   SELECT g, (SELECT id FROM tag LIMIT 1), 1.5, 0
		   FROM generate_series(now() - interval '20 days', now() - interval '2 hours', interval '1 minute') g`,
	} {
		if _, err := conn.Exec(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	for i := 0; i < 8; i++ {
		pgtest.DownFrom(ctx, t, conn, 2)
		pgtest.UpFrom(ctx, t, conn, 2)
		// Deterministic form of the same check: once UpFrom returns, no
		// re-created policy job may still be scheduled to run.
		var scheduled int
		if err := conn.QueryRow(ctx, `SELECT count(*) FROM timescaledb_information.jobs
			WHERE job_id >= 1000 AND scheduled`).Scan(&scheduled); err != nil {
			t.Fatal(err)
		}
		if scheduled != 0 {
			t.Fatalf("round %d: %d background jobs still scheduled after UpFrom", i, scheduled)
		}
	}
	// Rolling back to version 1 must also work (no jobs view may be left).
	pgtest.DownFrom(ctx, t, conn, 1)
	pgtest.UpFrom(ctx, t, conn, 1)
}
