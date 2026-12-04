package integration

import (
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
)

// Aggregate buckets are minute-aligned UTC rows (model.Aggregate.Valid), so the
// scenarios below run on the real one-minute grid: they start a few seconds
// before a minute boundary X (the bucket containing the start, [X-1m, X), is
// skipped), let bucket [X, X+1m) fill completely and be emitted at
// X+1m+grace, and stop shortly after, which flushes the partial bucket
// [X+1m, ...). They are the only slow scenarios (about 1 to 2 minutes each).

const (
	aggLead = 5 * time.Second // start this long before the boundary
	aggMin  = time.Minute
)

// nextBoundary returns the first minute boundary that is at least lead away.
func nextBoundary(lead time.Duration) time.Time {
	now := time.Now()
	x := now.Truncate(aggMin).Add(aggMin)
	if x.Sub(now) < lead+2*time.Second {
		x = x.Add(aggMin)
	}
	return x
}

// sleepUntil sleeps until t (no-op when t has passed).
func sleepUntil(t time.Time) { time.Sleep(time.Until(t)) }

// aggRow is one sample_1m row joined with its tag.
type aggRow struct {
	Bucket          time.Time
	Dev, Tag        string
	Avg, Min, Max   *float64
	NGood, NTotal   int
	Quality         int16
	latestSampleVal *float64
}

// aggRows returns all sample_1m rows ordered by bucket, device and tag.
func (e *env) aggRows() []aggRow {
	e.t.Helper()
	rows, err := e.conn.Query(e.ctx(), `SELECT m.bucket, t.device_id, t.key, m.avg, m.min, m.max, m.n_good, m.n_total, m.quality,
			(SELECT s.value FROM sample s WHERE s.tag_id = m.tag_id AND s.quality = 0 ORDER BY s.time DESC LIMIT 1)
		FROM sample_1m m JOIN tag t ON t.id = m.tag_id ORDER BY m.bucket, t.device_id, t.key`)
	require.NoError(e.t, err)
	defer rows.Close()
	var out []aggRow
	for rows.Next() {
		var r aggRow
		require.NoError(e.t, rows.Scan(&r.Bucket, &r.Dev, &r.Tag, &r.Avg, &r.Min, &r.Max, &r.NGood, &r.NTotal, &r.Quality, &r.latestSampleVal))
		out = append(out, r)
	}
	require.NoError(e.t, rows.Err())
	return out
}

// aggCfg returns a config with devices mtr-10..mtr-(10+n-1) on the default
// one-minute aggregation grid.
func (e *env) aggCfg(n int) (*config.Config, []string) {
	sim := e.startSim(unitRange(10, n)...)
	cfg := e.baseConfig(sim)
	setDevices(cfg, gwConnID, unitRange(10, n))
	return cfg, deviceIDs(cfg)
}

// checkNoDuplicateBuckets asserts one row per (tag, bucket) and no counter tag.
func (e *env) checkNoDuplicateBuckets() {
	e.t.Helper()
	assert.Zero(e.t, e.n(`SELECT count(*) FROM (SELECT tag_id, bucket FROM sample_1m GROUP BY 1, 2 HAVING count(*) > 1) d`),
		"duplicate (tag_id, bucket)")
	assert.Zero(e.t, e.n(`SELECT count(*) FROM sample_1m m JOIN tag t ON t.id = m.tag_id WHERE t.is_counter`),
		"counter tags are never aggregated")
}

// Scenario 12: 1-minute analog aggregates end to end.
func TestAggregates(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	cfg, devs := e.aggCfg(2)
	x := nextBoundary(aggLead)
	sleepUntil(x.Add(-aggLead))
	r := e.start(cfg)
	probe := e.probeBuffer(cfg.Buffer.Path)
	_ = probe

	// bucket [x, x+1m) is emitted at x+1m+grace; the partial one only at stop.
	e.waitLive(30*time.Second, devs, 1)
	sleepUntil(x.Add(aggMin + 2500*time.Millisecond))
	eventually(t, 15*time.Second, "full bucket reaches the database", func() bool {
		return e.n(`SELECT count(*) FROM sample_1m`) >= len(devs)*sampleTagsPerDevice
	})
	assert.Zero(t, e.n(`SELECT count(*) FROM sample_1m WHERE bucket >= $1`, x.Add(aggMin)),
		"the partial bucket is not written before shutdown")
	r.stop()

	rows := e.aggRows()
	full := map[string]bool{}
	partial := map[string]bool{}
	for _, row := range rows {
		key := row.Dev + "/" + row.Tag
		switch {
		case row.Bucket.Equal(x):
			full[key] = true
			// n_good = interval / fast poll, give or take the edges.
			assert.InDelta(t, wantGood(row.Tag), row.NGood, 2, "%s n_good of the full bucket", key)
		case row.Bucket.Equal(x.Add(aggMin)):
			partial[key] = true
			assert.Positive(t, row.NGood, "%s partial bucket", key)
			assert.Less(t, row.NGood, wantGood(row.Tag)/2, "%s partial bucket is short", key)
		default:
			t.Errorf("%s: unexpected bucket %s (start bucket %s must be skipped)", key, row.Bucket, x.Add(-aggMin))
		}
		assert.Equal(t, row.NTotal, row.NGood, "%s: all polls good", key)
		assert.Zero(t, row.Quality, "%s quality", key)
		require.NotNil(t, row.Avg, "%s avg", key)
		require.NotNil(t, row.latestSampleVal, "%s has sample rows", key)
		// the simulator serves constants: avg = min = max = the stored sample value
		assert.InDelta(t, *row.latestSampleVal, *row.Avg, 1e-6, "%s avg", key)
		assert.InDelta(t, *row.latestSampleVal, *row.Min, 1e-6, "%s min", key)
		assert.InDelta(t, *row.latestSampleVal, *row.Max, 1e-6, "%s max", key)
	}
	assert.Len(t, full, len(devs)*sampleTagsPerDevice, "every analog tag has a full bucket")
	assert.Len(t, partial, len(devs)*sampleTagsPerDevice, "every analog tag has the partial bucket flushed at stop")
	e.checkNoDuplicateBuckets()
	assert.EqualValues(t, r.stats().EnqueuedAggregates, e.n(`SELECT count(*) FROM sample_1m`),
		"every aggregate enqueued is in the database")
	assert.Zero(t, e.badRows())
}

// Scenario 13: a database outage across the moment a bucket is emitted. The
// aggregates are buffered and backfilled; none is lost or duplicated.
func TestAggregatesDBOutage(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	cfg, devs := e.aggCfg(2)
	x := nextBoundary(aggLead)
	sleepUntil(x.Add(-aggLead))
	r := e.start(cfg)
	probe := e.probeBuffer(cfg.Buffer.Path)
	e.waitLive(30*time.Second, devs, 1)
	require.True(t, r.stats().DBUp)

	// 6 s outage around the emission of bucket [x, x+1m) at x+1m+grace.
	sleepUntil(x.Add(aggMin - 3*time.Second))
	e.proxy.SetEnabled(false)
	sleepUntil(x.Add(aggMin + 2500*time.Millisecond))
	assert.Positive(t, probe.Stats().Aggregates, "the emitted bucket is buffered while the database is down")
	assert.Zero(t, e.n(`SELECT count(*) FROM sample_1m`), "nothing landed during the outage")
	sleepUntil(x.Add(aggMin + 3*time.Second))
	e.proxy.SetEnabled(true)

	eventually(t, 60*time.Second, "backfill drains the buffer", func() bool {
		return r.stats().DBUp && probe.Stats().Rows() == 0
	})
	assert.Equal(t, len(devs)*sampleTagsPerDevice, e.n(`SELECT count(*) FROM sample_1m WHERE bucket = $1`, x),
		"the bucket buffered during the outage landed after recovery")
	time.Sleep(2 * time.Second) // a little live data in the partial bucket
	r.stop()

	left := probe.Stats()
	st := r.stats()
	dbAgg := e.n(`SELECT count(*) FROM sample_1m`)
	assert.LessOrEqual(t, int64(dbAgg), st.EnqueuedAggregates, "the database holds no more aggregates than were enqueued")
	assert.GreaterOrEqual(t, int64(dbAgg+left.Aggregates), st.EnqueuedAggregates,
		"every enqueued aggregate is in the database or left in the buffer")
	if left.Aggregates == 0 {
		assert.EqualValues(t, st.EnqueuedAggregates, dbAgg, "every aggregate is in the database exactly once")
	}
	e.checkNoDuplicateBuckets()
	for _, row := range e.aggRows() {
		if row.Bucket.Equal(x) {
			assert.InDelta(t, wantGood(row.Tag), row.NGood, 2, "%s/%s n_good of the outage bucket", row.Dev, row.Tag)
		}
	}
	assert.Positive(t, st.Buffered, "rows went through the buffer")
	assert.Zero(t, st.DroppedMemAggregates)
	dbRows := int64(e.totalRows())
	assert.LessOrEqual(t, dbRows, st.Enqueued)
	assert.GreaterOrEqual(t, dbRows+int64(left.Rows()), st.Enqueued)
	assert.Zero(t, e.badRows())
}

// wantGood is the number of good polls of tag in a full bucket: the demand
// thd and energy blocks are polled at the slow interval (e_app_net is the one non-counter
// sample tag in the energy block), every other analog tag at the fast one.
func wantGood(tag string) int {
	if strings.HasPrefix(tag, "p_dmd_") || strings.HasPrefix(tag, "thd_") || tag == "e_app_net" {
		return int(aggMin / slowPoll)
	}
	return int(aggMin / fastPoll)
}
