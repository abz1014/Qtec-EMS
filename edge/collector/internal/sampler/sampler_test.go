package sampler

import (
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/live"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
)

type rec struct {
	mu      sync.Mutex
	batches []model.Batch
}

func (r *rec) Enqueue(b model.Batch) {
	r.mu.Lock()
	r.batches = append(r.batches, b)
	r.mu.Unlock()
}

func (r *rec) samples() []model.Sample {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []model.Sample
	for _, b := range r.batches {
		out = append(out, b.Samples...)
	}
	return out
}

func find(t *testing.T, ss []model.Sample, dev, tag string) []model.Sample {
	t.Helper()
	var out []model.Sample
	for _, s := range ss {
		if s.DeviceID == dev && s.TagKey == tag {
			out = append(out, s)
		}
	}
	return out
}

func fp(v float64) *float64 { return &v }

func TestQualityCases(t *testing.T) {
	snap := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	read := snap.Add(-1500 * time.Millisecond)
	cache := live.New(3)
	cache.Set("d1", "good", live.Entry{Value: fp(1.5), Quality: model.QualityGood, Time: read, Interval: 2 * time.Second})
	cache.Set("d1", "bad", live.Entry{Quality: model.QualityBadValue, Time: read, Interval: 2 * time.Second})
	cache.Set("d1", "cfg", live.Entry{Quality: model.QualityConfigError, Time: read, Interval: 2 * time.Second})
	cache.Set("d1", "cfg0", live.Entry{Quality: model.QualityConfigError, Interval: 2 * time.Second})
	cache.Set("d1", "old", live.Entry{Value: fp(9), Quality: model.QualityGood, Time: snap.Add(-time.Minute), Interval: 2 * time.Second})
	cache.Set("d1", "cnt", live.Entry{Quality: model.QualityGood, Time: read, Interval: time.Minute})
	cache.Set("d2", "x", live.Entry{Value: fp(2), Quality: model.QualityGood, Time: read, Interval: 2 * time.Second})
	cache.SetDeviceComm("d2", model.QualityCommFail, snap)

	r := &rec{}
	s := New(cache, map[quality.Key]bool{{Device: "d1", Tag: "cnt"}: true}, time.Minute, r, nil)
	n := s.Tick(snap)
	ss := r.samples()
	require.Len(t, ss, n)

	g := find(t, ss, "d1", "good")
	require.Len(t, g, 1)
	assert.True(t, g[0].Time.Equal(read), "good uses read time")
	assert.Equal(t, 1.5, *g[0].Value)
	assert.Equal(t, model.QualityGood, g[0].Quality)

	b := find(t, ss, "d1", "bad")
	require.Len(t, b, 1)
	assert.True(t, b[0].Time.Equal(read))
	assert.Nil(t, b[0].Value)
	assert.Equal(t, model.QualityBadValue, b[0].Quality)

	c := find(t, ss, "d1", "cfg")
	require.Len(t, c, 1)
	assert.True(t, c[0].Time.Equal(read))
	assert.Nil(t, c[0].Value)
	c0 := find(t, ss, "d1", "cfg0")
	require.Len(t, c0, 1)
	assert.True(t, c0[0].Time.Equal(snap), "zero read time falls back to snapshot")

	assert.Empty(t, find(t, ss, "d1", "old"), "stale skipped")
	assert.Empty(t, find(t, ss, "d1", "cnt"), "counters excluded")

	cf := find(t, ss, "d2", "x")
	require.Len(t, cf, 1)
	assert.True(t, cf[0].Time.Equal(snap), "comm_fail uses snapshot time")
	assert.Nil(t, cf[0].Value)
	assert.Equal(t, model.QualityCommFail, cf[0].Quality)
}

func TestDedupUnchangedRead(t *testing.T) {
	snap := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	cache := live.New(3)
	read := snap.Add(-time.Second)
	cache.Set("d", "t", live.Entry{Value: fp(1), Quality: model.QualityGood, Time: read, Interval: time.Minute})
	r := &rec{}
	s := New(cache, nil, time.Minute, r, nil)
	assert.Equal(t, 1, s.Tick(snap))
	assert.Equal(t, 0, s.Tick(snap.Add(time.Second)), "same read time is not re-emitted")
	cache.Set("d", "t", live.Entry{Value: fp(2), Quality: model.QualityGood, Time: read.Add(30 * time.Second), Interval: time.Minute})
	assert.Equal(t, 1, s.Tick(snap.Add(time.Minute)))
	assert.Len(t, r.samples(), 2)
}

func TestNextTick(t *testing.T) {
	now := time.Date(2026, 1, 1, 12, 0, 17, 300_000_000, time.UTC)
	assert.True(t, NextTick(now, time.Minute).Equal(time.Date(2026, 1, 1, 12, 1, 0, 0, time.UTC)))
	exact := time.Date(2026, 1, 1, 12, 1, 0, 0, time.UTC)
	assert.True(t, NextTick(exact, time.Minute).Equal(time.Date(2026, 1, 1, 12, 2, 0, 0, time.UTC)), "strictly after")
	assert.True(t, NextTick(now, time.Second).Equal(time.Date(2026, 1, 1, 12, 0, 18, 0, time.UTC)))
}
