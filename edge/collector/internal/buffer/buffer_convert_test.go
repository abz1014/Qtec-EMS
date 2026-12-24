package buffer

import (
	"context"
	"database/sql"
	"math"
	"math/big"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
)

// oldBuffer writes a buffer file as a collector without the conversion did:
// schema v1, no counter_whole column, raw counter values.
func oldBuffer(t *testing.T) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "buf.db")
	db, err := sql.Open("sqlite", p)
	require.NoError(t, err)
	defer func() { require.NoError(t, db.Close()) }()
	for _, q := range []string{
		`CREATE TABLE rows(id INTEGER PRIMARY KEY AUTOINCREMENT, kind INTEGER NOT NULL, time_ms INTEGER NOT NULL,
			device_id TEXT, tag_key TEXT, fval REAL, ival INTEGER, quality INTEGER, event_id TEXT, event_kind TEXT,
			detail TEXT, fmin REAL, fmax REAL, n_good INTEGER, n_total INTEGER)`,
		`PRAGMA user_version=1`,
		`INSERT INTO rows(kind,time_ms,device_id,tag_key,ival,quality) VALUES
			(1,1000,'d','kwh',12345,0), (1,2000,'d','kwh',NULL,2), (1,3000,'d','wh',77,0),
			(1,4000,'d','gone',5,0), (1,5000,'d','kwh',9223372036854775807,0)`,
	} {
		_, err := db.Exec(q)
		require.NoError(t, err, q)
	}
	return p
}

var factors = map[quality.Key]*big.Rat{
	{Device: "d", Tag: "kwh"}: big.NewRat(1000, 1),
	{Device: "d", Tag: "wh"}:  big.NewRat(1, 1),
}

func values(t *testing.T, b *Buffer) []any {
	t.Helper()
	batch, _, err := b.Peek(context.Background(), 100)
	require.NoError(t, err)
	var out []any
	for _, c := range batch.Counters {
		if c.Value == nil {
			out = append(out, c.Quality)
		} else {
			out = append(out, *c.Value)
		}
	}
	return out
}

func TestConvertCountersOnce(t *testing.T) {
	ctx := context.Background()
	p := oldBuffer(t)
	b, err := Open(p, 1<<30)
	require.NoError(t, err)

	n, err := b.ConvertCounters(ctx, factors)
	require.NoError(t, err)
	assert.Equal(t, 4, n)
	// kWh converted, NULL kept, Wh unchanged, unknown tag left alone, overflow is a bad value.
	want := []any{int64(12345000), model.QualityCommFail, int64(77), int64(5), model.QualityBadValue}
	assert.Equal(t, want, values(t, b))

	// Again, and again after a restart with rows the new collector buffered.
	n, err = b.ConvertCounters(ctx, factors)
	require.NoError(t, err)
	assert.Zero(t, n)
	_, err = b.Append(ctx, model.Batch{Counters: []model.CounterReading{
		{Time: time.UnixMilli(6000).UTC(), DeviceID: "d", TagKey: "kwh", Value: i64(12346000)}}})
	require.NoError(t, err)
	require.NoError(t, b.Close())
	b, err = Open(p, 1<<30)
	require.NoError(t, err)
	t.Cleanup(func() { _ = b.Close() })
	n, err = b.ConvertCounters(ctx, factors)
	require.NoError(t, err)
	assert.Zero(t, n)
	assert.Equal(t, append(want, int64(12346000)), values(t, b))
}

func TestConvertCountersInterrupted(t *testing.T) {
	ctx := context.Background()
	b, err := Open(oldBuffer(t), 1<<30)
	require.NoError(t, err)
	t.Cleanup(func() { _ = b.Close() })
	// Fail on a later row, after the first one has been updated.
	_, err = b.db.Exec(`CREATE TRIGGER stop BEFORE UPDATE ON rows WHEN old.tag_key='wh' BEGIN SELECT RAISE(ABORT,'power cut'); END`)
	require.NoError(t, err)
	_, err = b.ConvertCounters(ctx, factors)
	require.Error(t, err)
	assert.Equal(t, []any{int64(12345), model.QualityCommFail, int64(77), int64(5), int64(math.MaxInt64)}, values(t, b),
		"nothing may be half converted")

	_, err = b.db.Exec(`DROP TRIGGER stop`)
	require.NoError(t, err)
	n, err := b.ConvertCounters(ctx, factors)
	require.NoError(t, err)
	assert.Equal(t, 4, n)
	assert.Equal(t, int64(12345000), values(t, b)[0])
}
