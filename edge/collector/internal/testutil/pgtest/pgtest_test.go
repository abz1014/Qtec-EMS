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

// TestConcurrentMigrate applies migrations to several fresh databases at once,
// and rolls back and re-applies 0007 (cluster-wide role ems_app_rw) in each.
// Without the cluster-wide advisory lock this fails at random with
// "tuple concurrently updated".
func TestConcurrentMigrate(t *testing.T) {
	const n = 6
	for i := 0; i < n; i++ {
		t.Run("db", func(t *testing.T) {
			t.Parallel()
			dsn := pgtest.New(t)
			ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
			defer cancel()
			conn, err := pgx.Connect(ctx, dsn)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = conn.Close(context.Background()) }()
			pgtest.DownFrom(ctx, t, conn, 7)
			pgtest.UpFrom(ctx, t, conn, 7)
		})
	}
}
