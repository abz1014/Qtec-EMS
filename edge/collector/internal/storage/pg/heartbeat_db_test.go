package pg_test

import (
	"context"
	"testing"
	"time"
)

func TestBeatKeepsFirstStartAndMovesStartOnlyOnStart(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	row := func() (first, started, beat time.Time, version string) {
		t.Helper()
		if err := conn.QueryRow(ctx,
			`SELECT first_started_at, started_at, beat_at, version FROM collector_heartbeat`).
			Scan(&first, &started, &beat, &version); err != nil {
			t.Fatal(err)
		}
		return
	}
	if err := s.Beat(ctx, "v1", true); err != nil {
		t.Fatal(err)
	}
	first1, started1, beat1, v := row()
	if v != "v1" || !first1.Equal(started1) {
		t.Fatalf("first beat: first=%v started=%v version=%q", first1, started1, v)
	}
	time.Sleep(20 * time.Millisecond)
	if err := s.Beat(ctx, "v1", false); err != nil {
		t.Fatal(err)
	}
	first2, started2, beat2, _ := row()
	if !first2.Equal(first1) || !started2.Equal(started1) || !beat2.After(beat1) {
		t.Fatalf("plain beat must only move beat_at: %v %v %v", first2, started2, beat2)
	}
	time.Sleep(20 * time.Millisecond)
	if err := s.Beat(ctx, "v2", true); err != nil {
		t.Fatal(err)
	}
	first3, started3, _, v3 := row()
	if !first3.Equal(first1) || !started3.After(started1) || v3 != "v2" {
		t.Fatalf("a new start moves started_at, never first_started_at: %v %v %q", first3, started3, v3)
	}
	var n int
	if err := conn.QueryRow(ctx, `SELECT count(*) FROM collector_heartbeat`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("exactly one row, got %d (%v)", n, err)
	}
}
