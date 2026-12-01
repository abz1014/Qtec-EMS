package store_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/store"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

func TestSyncRevisions(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	revs := func() int { return count(t, conn, `SELECT count(*) FROM config_revision`) }
	evs := func() int { return count(t, conn, `SELECT count(*) FROM event WHERE kind='config_changed'`) }

	a := spec("d1", "d2")
	for range 2 {
		if err := s.Sync(ctx, a); err != nil {
			t.Fatal(err)
		}
	}
	if revs() != 1 || evs() != 0 {
		t.Fatalf("same spec twice: revs=%d evs=%d", revs(), evs())
	}

	b := spec("d1", "d2")
	b.Devices[0].Tags[1].Unit = "kHz"
	if err := s.Sync(ctx, b); err != nil {
		t.Fatal(err)
	}
	if revs() != 2 || evs() != 1 {
		t.Fatalf("after change: revs=%d evs=%d", revs(), evs())
	}
	_, ha, _ := store.SpecHash(a)
	_, hb, _ := store.SpecHash(b)
	var from, to, rid string
	if err := conn.QueryRow(ctx, `SELECT detail->>'from', detail->>'to', detail->>'revision_id'
FROM event WHERE kind='config_changed'`).Scan(&from, &to, &rid); err != nil {
		t.Fatal(err)
	}
	var wantID string
	if err := conn.QueryRow(ctx, `SELECT id::text FROM config_revision ORDER BY id DESC LIMIT 1`).Scan(&wantID); err != nil {
		t.Fatal(err)
	}
	if from != ha || to != hb || rid != wantID {
		t.Fatalf("event detail from=%s to=%s rev=%s; want %s %s %s", from, to, rid, ha, hb, wantID)
	}

	if err := s.Sync(ctx, a); err != nil {
		t.Fatal(err)
	}
	if revs() != 3 || evs() != 2 {
		t.Fatalf("after revert: revs=%d evs=%d", revs(), evs())
	}
}

func TestSpecHashOrderIndependent(t *testing.T) {
	a := spec("d1", "d2")
	b := spec("d1", "d2")
	b.Devices[0], b.Devices[1] = b.Devices[1], b.Devices[0]
	b.Devices[0].Tags[0], b.Devices[0].Tags[2] = b.Devices[0].Tags[2], b.Devices[0].Tags[0]
	// spec() assigns unit ids by position; swap back so only order differs.
	b.Devices[0].UnitID, b.Devices[1].UnitID = 11, 10
	_, ha, err := store.SpecHash(a)
	if err != nil {
		t.Fatal(err)
	}
	_, hb, _ := store.SpecHash(b)
	if ha != hb {
		t.Fatal("hash depends on input order")
	}
	c := spec("d1", "d2")
	c.Devices[1].Enabled = false
	if _, hc, _ := store.SpecHash(c); hc == ha {
		t.Fatal("hash ignores change")
	}
	// Input must not be mutated by canonicalisation.
	if a.Devices[0].ID != "d1" {
		t.Fatal("input mutated")
	}
}

func TestConfigRevisionMigrationRoundTrip(t *testing.T) {
	_, conn := newStore(t)
	ctx := context.Background()
	dir, err := pgtest.FindMigrationsDir()
	if err != nil {
		t.Fatal(err)
	}
	run := func(name string) {
		b, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := conn.Exec(ctx, string(b)); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
	}
	exists := func() bool {
		return count(t, conn, `SELECT count(*) FROM pg_tables WHERE tablename='config_revision'`) == 1
	}
	run("0005_config_revision.down.sql")
	if exists() {
		t.Fatal("table survives down")
	}
	run("0005_config_revision.up.sql")
	if !exists() {
		t.Fatal("table missing after up")
	}
}
