// Package sampler turns the live cache into analog sample rows once per
// sample interval, aligned to the wall clock.
package sampler

import (
	"context"
	"log/slog"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/live"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
)

// DefaultInterval is the sample interval used when none is given.
const DefaultInterval = 60 * time.Second

// Enqueuer receives the produced rows. Enqueue must not block.
type Enqueuer interface {
	Enqueue(model.Batch)
}

// Sampler snapshots all non-counter tags every interval.
type Sampler struct {
	cache    *live.Cache
	counters map[quality.Key]bool
	interval time.Duration
	enq      Enqueuer
	log      *slog.Logger
	now      func() time.Time

	// emitted holds the read time of the last good/bad_value row per tag, so
	// an unchanged reading is not emitted twice.
	emitted map[quality.Key]time.Time
}

// New returns a Sampler. counterKeys lists the counter tags, which are never
// sampled (they are written by the slow poll). interval <= 0 selects
// DefaultInterval; log may be nil.
func New(cache *live.Cache, counterKeys map[quality.Key]bool, interval time.Duration,
	enq Enqueuer, log *slog.Logger) *Sampler {
	if interval <= 0 {
		interval = DefaultInterval
	}
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	return &Sampler{
		cache: cache, counters: counterKeys, interval: interval, enq: enq,
		log: log, now: time.Now, emitted: map[quality.Key]time.Time{},
	}
}

// NextTick returns the first wall-aligned multiple of interval strictly after now.
func NextTick(now time.Time, interval time.Duration) time.Time {
	return now.Truncate(interval).Add(interval)
}

// Run samples at each aligned tick until ctx is done.
func (s *Sampler) Run(ctx context.Context) {
	for {
		wait := time.Until(NextTick(s.now(), s.interval))
		t := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			t.Stop()
			return
		case <-t.C:
		}
		s.Tick(s.now())
	}
}

// Tick takes one snapshot at now and enqueues the resulting rows. It returns
// the number of rows produced.
func (s *Sampler) Tick(now time.Time) int {
	snapTime := model.Trunc(now)
	var rows []model.Sample
	for dev, tags := range s.cache.Snapshot(now) {
		for key, e := range tags {
			k := quality.Key{Device: dev, Tag: key}
			if s.counters[k] {
				continue
			}
			row := model.Sample{DeviceID: dev, TagKey: key, Quality: e.Quality}
			switch e.Quality {
			case model.QualityGood, model.QualityBadValue:
				row.Time = model.Trunc(e.Time)
				if prev, ok := s.emitted[k]; ok && prev.Equal(row.Time) {
					continue
				}
				s.emitted[k] = row.Time
				if e.Quality == model.QualityGood {
					row.Value = e.Value
				}
			case model.QualityCommFail:
				row.Time = snapTime
			case model.QualityConfigError:
				row.Time = snapTime
				if !e.Time.IsZero() {
					row.Time = model.Trunc(e.Time)
				}
			default: // stale and unknown are never stored
				continue
			}
			rows = append(rows, row)
		}
	}
	if len(rows) > 0 {
		s.enq.Enqueue(model.Batch{Samples: rows})
	}
	s.log.Debug("sample tick", "rows", len(rows))
	return len(rows)
}
