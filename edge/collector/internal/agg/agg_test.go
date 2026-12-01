package agg

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	dto "github.com/prometheus/client_model/go"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/live"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/metrics"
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

func (r *rec) rows() []model.Aggregate {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []model.Aggregate
	for _, b := range r.batches {
		out = append(out, b.Aggregates...)
	}
	return out
}

type fakeClock struct {
	mu     sync.Mutex
	now    time.Time
	timers []fakeTimer
}

type fakeTimer struct {
	at time.Time
	ch chan time.Time
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) After(d time.Duration) <-chan time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	ch := make(chan time.Time, 1)
	c.timers = append(c.timers, fakeTimer{c.now.Add(d), ch})
	return ch
}

func (c *fakeClock) pending() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.timers)
}

// advance moves time to t and fires due timers.
func (c *fakeClock) advance(t time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = t
	rest := c.timers[:0]
	for _, tm := range c.timers {
		if !tm.at.After(t) {
			tm.ch <- t
		} else {
			rest = append(rest, tm)
		}
	}
	c.timers = rest
}

var t0 = time.Date(2026, 1, 1, 10, 0, 30, 0, time.UTC) // start inside the 10:00 bucket

func fp(v float64) *float64 { return &v }

func good(v float64, at time.Time) live.Entry {
	return live.Entry{Value: fp(v), Quality: model.QualityGood, Time: at}
}

func setup(counters map[quality.Key]bool) (*Aggregator, *rec, *fakeClock) {
	r := &rec{}
	c := &fakeClock{now: t0}
	return New(counters, time.Minute, time.Second, r, c, nil), r, c
}

var m1 = t0.Truncate(time.Minute).Add(time.Minute) // 10:01

func TestAggregateStats(t *testing.T) {
	tests := []struct {
		name        string
		obs         []live.Entry
		avg, lo, hi *float64
		nGood, nTot int32
		wantQuality model.Quality
	}{
		{"good only", []live.Entry{good(1, m1), good(5, m1.Add(time.Second)), good(3, m1.Add(2*time.Second))},
			fp(3), fp(1), fp(5), 3, 3, model.QualityGood},
		{"single", []live.Entry{good(-2, m1)}, fp(-2), fp(-2), fp(-2), 1, 1, model.QualityGood},
		{"mixed", []live.Entry{good(10, m1), {Quality: model.QualityBadValue, Time: m1}, good(20, m1), {Quality: model.QualityCommFail, Time: m1}},
			fp(15), fp(10), fp(20), 2, 4, model.QualityGood},
		{"comm_fail only", []live.Entry{{Quality: model.QualityCommFail, Time: m1}, {Quality: model.QualityCommFail, Time: m1}},
			nil, nil, nil, 0, 2, model.QualityCommFail},
		{"last non-good wins", []live.Entry{{Quality: model.QualityCommFail, Time: m1}, {Quality: model.QualityBadValue, Time: m1}},
			nil, nil, nil, 0, 2, model.QualityBadValue},
		{"lead bool", []live.Entry{{Lead: new(true), Quality: model.QualityGood, Time: m1}, {Lead: new(false), Quality: model.QualityGood, Time: m1}},
			fp(0.5), fp(0), fp(1), 2, 2, model.QualityGood},
		{"stale ignored", []live.Entry{good(4, m1), {Value: fp(9), Quality: model.QualityStale, Time: m1}},
			fp(4), fp(4), fp(4), 1, 1, model.QualityGood},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			a, r, _ := setup(nil)
			for _, e := range tc.obs {
				a.Observe("d", "k", e)
			}
			require.Equal(t, 1, a.Tick(m1.Add(time.Minute+time.Second)))
			rows := r.rows()
			require.Len(t, rows, 1)
			row := rows[0]
			require.NoError(t, row.Valid())
			require.Equal(t, m1, row.Bucket)
			require.Equal(t, "d", row.DeviceID)
			require.Equal(t, "k", row.TagKey)
			require.Equal(t, tc.avg, row.Avg)
			require.Equal(t, tc.lo, row.Min)
			require.Equal(t, tc.hi, row.Max)
			require.Equal(t, tc.nGood, row.NGood)
			require.Equal(t, tc.nTot, row.NTotal)
			require.Equal(t, tc.wantQuality, row.Quality)
		})
	}
}

func TestCounterSkippedAndMultiKey(t *testing.T) {
	a, r, _ := setup(map[quality.Key]bool{{Device: "d", Tag: "cnt"}: true})
	a.Observe("d", "cnt", good(1, m1))
	a.Observe("d", "b", good(2, m1))
	a.Observe("d", "a", good(3, m1))
	a.Observe("e", "a", good(4, m1))
	require.Equal(t, 3, a.Tick(m1.Add(time.Minute+time.Second)))
	rows := r.rows()
	require.Len(t, rows, 3)
	require.Equal(t, []string{"d/a", "d/b", "e/a"},
		[]string{rows[0].DeviceID + "/" + rows[0].TagKey, rows[1].DeviceID + "/" + rows[1].TagKey, rows[2].DeviceID + "/" + rows[2].TagKey})
	require.Len(t, r.batches, 1)
}

func TestFirstPartialBucketSkipped(t *testing.T) {
	a, r, _ := setup(nil)
	cur := t0.Truncate(time.Minute)
	a.Observe("d", "k", good(1, t0))
	a.Observe("d", "k", good(1, cur.Add(-time.Minute))) // before start: also ignored
	a.Observe("d", "k", good(7, m1))
	require.Equal(t, 1, a.Tick(m1.Add(time.Minute+time.Second)))
	rows := r.rows()
	require.Len(t, rows, 1)
	require.Equal(t, m1, rows[0].Bucket)
	require.Equal(t, 0, a.Tick(m1.Add(time.Hour)))
}

func TestCloseFlushesPartial(t *testing.T) {
	a, r, _ := setup(nil)
	a.Observe("d", "k", good(2, m1))
	a.Observe("d", "k", good(4, m1.Add(10*time.Second)))
	require.Equal(t, 0, a.Tick(m1.Add(30*time.Second)))
	require.Equal(t, 1, a.Close())
	rows := r.rows()
	require.Len(t, rows, 1)
	require.Equal(t, 3.0, *rows[0].Avg)
	require.Equal(t, int32(2), rows[0].NTotal)
	// after Close nothing more is accepted or emitted
	a.Observe("d", "k", good(9, m1.Add(20*time.Second)))
	require.Equal(t, 0, a.Close())
	require.Len(t, r.rows(), 1)
}

func TestStartThenCloseInSameBucketEmitsNothing(t *testing.T) {
	a, r, _ := setup(nil)
	a.Observe("d", "k", good(1, t0))
	require.Equal(t, 0, a.Close())
	require.Empty(t, r.rows())
}

func TestLateReadDropped(t *testing.T) {
	a, r, _ := setup(nil)
	a.Observe("late", "k", good(1, m1))
	require.Equal(t, 1, a.Tick(m1.Add(time.Minute+time.Second)))
	before := counterVal(metrics.AggLateReads.WithLabelValues("late"))
	rowsBefore := counterVal(metrics.AggRows.WithLabelValues("late"))
	a.Observe("late", "k", good(100, m1.Add(59*time.Second)))
	require.Equal(t, before+1, counterVal(metrics.AggLateReads.WithLabelValues("late")))
	require.Equal(t, 0, a.Tick(m1.Add(10*time.Minute)))
	require.Len(t, r.rows(), 1)
	require.Equal(t, rowsBefore, counterVal(metrics.AggRows.WithLabelValues("late")))
	// next bucket still accepted
	a.Observe("late", "k", good(5, m1.Add(time.Minute)))
	require.Equal(t, 1, a.Tick(m1.Add(2*time.Minute+time.Second)))
}

func TestRowsMetric(t *testing.T) {
	a, _, _ := setup(nil)
	before := counterVal(metrics.AggRows.WithLabelValues("mdev"))
	a.Observe("mdev", "a", good(1, m1))
	a.Observe("mdev", "b", good(1, m1))
	a.Tick(m1.Add(time.Minute + time.Second))
	require.Equal(t, before+2, counterVal(metrics.AggRows.WithLabelValues("mdev")))
}

func TestTickRespectsGrace(t *testing.T) {
	a, r, _ := setup(nil)
	a.Observe("d", "k", good(1, m1))
	require.Equal(t, 0, a.Tick(m1.Add(time.Minute)))
	require.Equal(t, 0, a.Tick(m1.Add(time.Minute+time.Second-1)))
	require.Equal(t, 1, a.Tick(m1.Add(time.Minute+time.Second)))
	require.Len(t, r.rows(), 1)
}

func TestNextTick(t *testing.T) {
	g := time.Second
	require.Equal(t, time.Date(2026, 1, 1, 10, 1, 1, 0, time.UTC), NextTick(t0, time.Minute, g))
	// exactly at a tick: strictly after
	at := time.Date(2026, 1, 1, 10, 1, 1, 0, time.UTC)
	require.Equal(t, at.Add(time.Minute), NextTick(at, time.Minute, g))
	require.Equal(t, at, NextTick(at.Add(-time.Nanosecond), time.Minute, g))
}

func TestRunEmissionTiming(t *testing.T) {
	a, r, clk := setup(nil)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { a.Run(ctx); close(done) }()

	waitTimer := func() {
		require.Eventually(t, func() bool { return clk.pending() == 1 }, time.Second, time.Millisecond)
	}
	waitTimer()
	// first tick is 10:01:01; the 10:00 bucket (skipped) is closed then.
	a.Observe("d", "k", good(1, m1))
	clk.advance(time.Date(2026, 1, 1, 10, 1, 1, 0, time.UTC))
	waitTimer()
	require.Empty(t, r.rows(), "bucket 10:01 must not emit at its start")
	clk.advance(time.Date(2026, 1, 1, 10, 2, 1, 0, time.UTC))
	require.Eventually(t, func() bool { return len(r.rows()) == 1 }, time.Second, time.Millisecond)
	require.Equal(t, m1, r.rows()[0].Bucket)
	cancel()
	<-done
}

func TestObserverIntegration(t *testing.T) {
	a, r, _ := setup(nil)
	c := live.New(3)
	c.SetObserver(a.Observer())
	c.Set("d", "k", live.Entry{Value: fp(2), Quality: model.QualityGood, Time: m1.Add(time.Second), Interval: time.Second})
	c.SetDeviceComm("d", model.QualityCommFail, m1.Add(5*time.Second))
	require.Equal(t, 1, a.Tick(m1.Add(time.Minute+time.Second)))
	row := r.rows()[0]
	require.Equal(t, int32(1), row.NGood)
	require.Equal(t, int32(2), row.NTotal)
	require.Equal(t, 2.0, *row.Avg)
}

func TestConcurrentObserve(t *testing.T) {
	a, r, _ := setup(nil)
	var wg sync.WaitGroup
	const per = 500
	for w := 0; w < 8; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			dev := fmt.Sprintf("cd%d", w%4)
			for i := 0; i < per; i++ {
				a.Observe(dev, "k", good(float64(i%10), m1.Add(time.Duration(i%50)*time.Second)))
				if i%100 == 0 {
					a.Tick(m1.Add(30 * time.Second)) // concurrent no-op emission
				}
			}
		}(w)
	}
	wg.Wait()
	require.Equal(t, 4, a.Close())
	var total int32
	for _, row := range r.rows() {
		require.NoError(t, row.Valid())
		total += row.NTotal
	}
	require.Equal(t, int32(8*per), total)
}

func counterVal(c prometheus.Metric) float64 {
	m := &dto.Metric{}
	if err := c.Write(m); err != nil {
		panic(err)
	}
	return m.GetCounter().GetValue()
}
