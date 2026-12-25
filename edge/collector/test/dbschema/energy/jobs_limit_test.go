// Tests for db/migrations/0029 (owner answers 98 and 198): the energy jobs on compressed history with many meters.
package energy_test

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

const (
	limitGUC    = `SHOW timescaledb.max_tuples_decompressed_per_dml_transaction`
	manyMeters  = 150
	perMeter    = 1500 // one-minute readings, so each meter's newest compressed batch is a full 1000 rows
	md5Energy1m = `SELECT md5(string_agg(x::text, '|' ORDER BY tag_id, bucket)) FROM energy_1m x`
)

// manyOld gives manyMeters meters perMeter readings ending at end, computes them and returns the env.
func manyOld(t *testing.T, end time.Time) *env {
	t.Helper()
	e := newEnv(t)
	e.exec(`INSERT INTO tag(device_id,key,is_counter) SELECT 'd1', 'm' || g, true FROM generate_series(1, $1) g`, manyMeters)
	e.exec(`INSERT INTO counter_reading(time,tag_id,value,quality)
SELECT $1::timestamptz - m * interval '1 minute', t.id, 100000 - m, 0 FROM tag t, generate_series(0, $2::int - 1) m`, end, perMeter)
	e.compute(end.Add(-48*time.Hour), end.Add(time.Hour))
	return e
}

func (e *env) limitUnchanged() {
	e.t.Helper()
	other, err := pgx.Connect(e.ctx, e.conn.Config().ConnString())
	if err != nil {
		e.t.Fatal(err)
	}
	defer func() { _ = other.Close(e.ctx) }()
	var here, there string
	e.one(&here, limitGUC)
	// the extension must be loaded in the new session before the setting can be shown
	if _, err := other.Exec(e.ctx, `SELECT count(*) FROM energy_1m`); err != nil {
		e.t.Fatal(err)
	}
	if err := other.QueryRow(e.ctx, limitGUC).Scan(&there); err != nil {
		e.t.Fatal(err)
	}
	if here != "100000" || there != "100000" {
		e.t.Fatalf("decompression limit after the job: this session %s, another %s, want 100000", here, there)
	}
}

// The 8-day job deletes and rewrites its rows. Its window starts inside compressed history: here inside the newest
// 1000-row batch of every meter, so those batches are decompressed (more than 100000 rows from about 100 meters).
func TestBackfillJobManyMetersCompressed(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Minute)
	e := manyOld(t, now.Add(-8*24*time.Hour+500*time.Minute))
	var want, got string
	e.one(&want, md5Energy1m)
	e.compressAll()
	e.limitUnchanged()
	e.exec(`CALL ems_energy_backfill_job(0, NULL)`)
	e.limitUnchanged()
	e.one(&got, md5Energy1m)
	if got != want {
		t.Fatalf("totals on compressed history differ from the uncompressed run")
	}
}

// The plant was off (the counters did not move): the row of that stretch starts before the window of the 5-minute job
// and lies in compressed history, so only the upsert decompresses (one batch of up to 1000 rows per meter).
func TestRecentJobManyMetersSeedInCompressedHistory(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Minute)
	e := manyOld(t, now.Add(-10*time.Hour))
	e.exec(`INSERT INTO counter_reading(time,tag_id,value,quality) SELECT $1, id, 100000, 0 FROM tag`, now.Add(-time.Hour))
	e.compute(now.Add(-2*time.Hour), now)
	var want, got string
	e.one(&want, md5Energy1m)
	e.compressAll()
	e.exec(`CALL ems_energy_recent_job(0, NULL)`)
	e.limitUnchanged()
	e.one(&got, md5Energy1m)
	if got != want {
		t.Fatalf("totals on compressed history differ from the uncompressed run")
	}
}
