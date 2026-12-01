// Package agg builds per-tag 1-minute avg/min/max aggregates at the edge from
// every poll observed on the live cache. The database only receives 60 s
// snapshots, so these aggregates cannot be derived there.
package agg

import (
	"context"
	"log/slog"
	"math"
	"sort"
	"sync"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/live"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/metrics"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
)

// DefaultInterval is the bucket length used when none is given.
const DefaultInterval = time.Minute

// DefaultGrace is the grace period after a bucket ends used when none is given
// (the fast poll interval).
const DefaultGrace = time.Second

// Enqueuer receives the produced rows. Enqueue must not block.
type Enqueuer interface {
	Enqueue(model.Batch)
}

// Clock abstracts time for tests.
type Clock interface {
	Now() time.Time
	// After returns a channel that fires once after d.
	After(d time.Duration) <-chan time.Time
}

type realClock struct{}

func (realClock) Now() time.Time                         { return time.Now() }
func (realClock) After(d time.Duration) <-chan time.Time { return time.After(d) }

type acc struct {
	sum, min, max float64
	nGood, nTotal int32
	lastBad       model.Quality
}

type bucketKey = time.Time

// Aggregator accumulates observations into per-minute buckets. Observe is safe
// for concurrent use.
type Aggregator struct {
	counters map[quality.Key]bool
	interval time.Duration
	grace    time.Duration
	enq      Enqueuer
	clock    Clock
	log      *slog.Logger

	mu      sync.Mutex
	buckets map[bucketKey]map[quality.Key]*acc
	// startBucket is the bucket containing the start time; it is never emitted.
	startBucket time.Time
	// closedUntil is the end of the last emitted bucket; observations in
	// earlier buckets are late.
	closedUntil time.Time
	closed      bool
}

// New returns an Aggregator. counterKeys lists the counter tags, which are not
// aggregated. interval <= 0 selects DefaultInterval (it must be a multiple of
// one minute for the rows to be valid); grace <= 0 selects DefaultGrace; clock
// nil selects the wall clock; log may be nil. The bucket containing the
// current time is skipped, so a restart never emits a partial minute.
func New(counterKeys map[quality.Key]bool, interval, grace time.Duration,
	enq Enqueuer, clock Clock, log *slog.Logger) *Aggregator {
	if interval <= 0 {
		interval = DefaultInterval
	}
	if grace <= 0 {
		grace = DefaultGrace
	}
	if clock == nil {
		clock = realClock{}
	}
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	return &Aggregator{
		counters: counterKeys, interval: interval, grace: grace, enq: enq,
		clock: clock, log: log,
		buckets:     map[bucketKey]map[quality.Key]*acc{},
		startBucket: clock.Now().UTC().Truncate(interval),
	}
}

// Observer returns the function to install with live.Cache.SetObserver.
func (a *Aggregator) Observer() func(dev, key string, e live.Entry) { return a.Observe }

// Observe records one observation. It only takes a mutex and updates an
// accumulator, so it is cheap enough for the poll hot path. Counter tags and
// observations that are not persistable (stale) are ignored; a bool lead value
// counts as 0/1.
func (a *Aggregator) Observe(dev, key string, e live.Entry) {
	k := quality.Key{Device: dev, Tag: key}
	if a.counters[k] {
		return
	}
	q := e.Quality
	var v float64
	switch q {
	case model.QualityGood:
		switch {
		case e.Value != nil:
			v = *e.Value
		case e.Lead != nil:
			if *e.Lead {
				v = 1
			}
		default:
			q = model.QualityBadValue
		}
		if q == model.QualityGood && (math.IsNaN(v) || math.IsInf(v, 0)) {
			q = model.QualityBadValue
		}
	case model.QualityCommFail, model.QualityBadValue, model.QualityConfigError:
	default:
		return
	}
	b := e.Time.UTC().Truncate(a.interval)

	a.mu.Lock()
	defer a.mu.Unlock()
	if a.closed || !b.After(a.startBucket) {
		return
	}
	if b.Before(a.closedUntil) {
		metrics.AggLateReads.WithLabelValues(dev).Inc()
		return
	}
	m := a.buckets[b]
	if m == nil {
		m = map[quality.Key]*acc{}
		a.buckets[b] = m
	}
	c := m[k]
	if c == nil {
		c = &acc{}
		m[k] = c
	}
	c.nTotal++
	if q == model.QualityGood {
		if c.nGood == 0 || v < c.min {
			c.min = v
		}
		if c.nGood == 0 || v > c.max {
			c.max = v
		}
		c.sum += v
		c.nGood++
	} else {
		c.lastBad = q
	}
}

// NextTick returns the first wall-aligned bucket end plus grace strictly after now.
func NextTick(now time.Time, interval, grace time.Duration) time.Time {
	return now.Add(-grace).Truncate(interval).Add(interval).Add(grace)
}

// Run emits closed buckets at bucket end + grace until ctx is done. It does
// not flush on exit; call Close for that.
func (a *Aggregator) Run(ctx context.Context) {
	for {
		wait := NextTick(a.clock.Now(), a.interval, a.grace).Sub(a.clock.Now())
		select {
		case <-ctx.Done():
			return
		case <-a.clock.After(wait):
		}
		a.Tick(a.clock.Now())
	}
}

// Tick emits every bucket whose end plus grace is not after now and returns
// the number of rows enqueued.
func (a *Aggregator) Tick(now time.Time) int {
	return a.emit(now, false)
}

// Close flushes every remaining bucket including the current partial one and
// stops accepting observations. It is idempotent.
func (a *Aggregator) Close() int {
	return a.emit(time.Time{}, true)
}

func (a *Aggregator) emit(now time.Time, final bool) int {
	a.mu.Lock()
	if final {
		a.closed = true
	}
	var due []time.Time
	for b := range a.buckets {
		if final || !b.Add(a.interval+a.grace).After(now) {
			due = append(due, b)
		}
	}
	sort.Slice(due, func(i, j int) bool { return due[i].Before(due[j]) })
	var rows []model.Aggregate
	for _, b := range due {
		m := a.buckets[b]
		delete(a.buckets, b)
		if end := b.Add(a.interval); end.After(a.closedUntil) {
			a.closedUntil = end
		}
		keys := make([]quality.Key, 0, len(m))
		for k := range m {
			keys = append(keys, k)
		}
		sort.Slice(keys, func(i, j int) bool {
			if keys[i].Device != keys[j].Device {
				return keys[i].Device < keys[j].Device
			}
			return keys[i].Tag < keys[j].Tag
		})
		for _, k := range keys {
			row := m[k].row(b, k)
			if err := row.Valid(); err != nil {
				a.log.Error("dropping invalid aggregate", "err", err)
				continue
			}
			metrics.AggRows.WithLabelValues(k.Device).Inc()
			rows = append(rows, row)
		}
	}
	a.mu.Unlock()
	if len(rows) > 0 {
		a.enq.Enqueue(model.Batch{Aggregates: rows})
	}
	a.log.Debug("aggregate tick", "rows", len(rows))
	return len(rows)
}

func (c *acc) row(b time.Time, k quality.Key) model.Aggregate {
	r := model.Aggregate{Bucket: b, DeviceID: k.Device, TagKey: k.Tag, NGood: c.nGood, NTotal: c.nTotal}
	if c.nGood > 0 {
		avg, lo, hi := c.sum/float64(c.nGood), c.min, c.max
		r.Avg, r.Min, r.Max = &avg, &lo, &hi
		r.Quality = model.QualityGood
	} else {
		r.Quality = c.lastBad
	}
	return r
}
