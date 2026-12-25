package poller

import (
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/decode"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/live"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/metrics"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
)

func allValid(valid []bool, off, n uint16) bool {
	if int(off)+int(n) > len(valid) {
		return false
	}
	for _, v := range valid[off : off+n] {
		if !v {
			return false
		}
	}
	return true
}

func f64(v float64) *float64 { return &v }

// processRead handles a read that reached the device (no comm failure): it
// updates the cache, device state, metrics and builds the rows to enqueue.
// Tags whose registers are missing (a failed split span, or a non-comm
// exception) become config_error.
func (w *Worker) processRead(dev *registry.Device, blk *registry.Block, data BlockData, out Outcome,
	interval time.Duration) model.Batch {
	var b model.Batch
	if out.SplitEvent != nil {
		b.Events = append(b.Events, *out.SplitEvent)
	}
	if out.Err != nil {
		w.logConfigErr(dev, blk, out)
	}
	if ev := w.states[dev.ID].ObserveSuccess(data.Time); ev != nil {
		b.Events = append(b.Events, *ev)
		w.log.Info("device back online", "device", dev.ID)
	}
	if data.Time.IsZero() {
		data.Time = model.Now()
	}
	slow := blk.Rate == config.RateSlow
	anyGood := false

	for _, tr := range blk.Tags {
		res := decode.Result{Quality: model.QualityConfigError}
		if allValid(data.Valid, tr.Offset, tr.Words) {
			r, err := decode.Decode(tr.Spec, data.Words[tr.Offset:tr.Offset+tr.Words], dev.WordOrder)
			if err != nil {
				w.logDecodeErr(dev, blk, tr.Key, err)
			}
			res = r
		}
		good := res.Quality == model.QualityGood
		anyGood = anyGood || good

		e := live.Entry{
			Value: res.Float, Int: res.Int, Lead: res.Lead,
			Quality: res.Quality, Time: data.Time, Interval: interval,
		}
		if tr.Counter {
			e.Unit = tr.Unit
		}
		w.cache.Set(dev.ID, tr.Key, e)
		if tr.LeadTag != "" {
			var lead *float64
			if good && res.Lead != nil {
				lead = f64(0)
				if *res.Lead {
					lead = f64(1)
				}
			}
			w.cache.Set(dev.ID, tr.LeadTag, live.Entry{
				Value: lead, Quality: res.Quality, Time: data.Time, Interval: interval,
			})
		}

		if tr.Counter && slow {
			row := model.CounterReading{Time: data.Time, DeviceID: dev.ID, TagKey: tr.Key, Quality: res.Quality}
			if good && res.Int != nil {
				v := *res.Int
				row.Value = &v
				if ev := w.counters.Observe(dev.ID, tr.Key, v, data.Time); ev != nil {
					b.Events = append(b.Events, *ev)
					w.log.Warn("counter reset", "device", dev.ID, "tag", tr.Key)
				}
			} else {
				row.Quality = badQuality(res.Quality)
			}
			b.Counters = append(b.Counters, row)
		}
	}

	metrics.DeviceOnline.WithLabelValues(dev.ID).Set(1)
	if anyGood {
		metrics.LastGoodRead.WithLabelValues(dev.ID).Set(float64(data.Time.UnixMilli()) / 1000)
	}
	return b
}

// badQuality guards the counter row quality: a row without a value must carry
// a persistable non-good quality.
func badQuality(q model.Quality) model.Quality {
	if q == model.QualityGood || !q.Persistable() {
		return model.QualityBadValue
	}
	return q
}

// processCommFail handles a read that failed at the communication level.
// A device goes offline only after OfflineAfterCycles failed poll cycles in a
// row; one cycle is one failed read of the device's first block (after its
// retries). Before that the cache keeps its last values (they age into stale)
// and only slow counter blocks record explicit comm_fail gap rows.
func (w *Worker) processCommFail(dev *registry.Device, blk *registry.Block, out Outcome, probe bool) model.Batch {
	var b model.Batch
	now := model.Now()
	if out.Reason == ReasonConnection {
		// The connection to the gateway itself failed: no meter behind it can be reached, so this
		// attempt is a failed cycle for every enabled meter of the connection, not only for this one.
		for _, d := range w.conn.Devices {
			w.failCycle(d, blk, out, now, &b)
		}
	} else if len(dev.Blocks) > 0 && dev.Blocks[0] == blk {
		w.failCycle(dev, blk, out, now, &b)
	}
	if !probe {
		b.Counters = append(b.Counters, w.commFailCounters(dev, blk, now).Counters...)
	}
	return b
}

// failCycle counts one failed poll cycle for dev and, when that makes it
// offline, adds the comm_fail event to b and flips its cache and metrics.
func (w *Worker) failCycle(dev *registry.Device, blk *registry.Block, out Outcome, now time.Time, b *model.Batch) {
	st := w.states[dev.ID]
	if ev := st.ObserveFailureCycle(out.Reason, now, w.cfg.OfflineAfterCycles); ev != nil {
		b.Events = append(b.Events, *ev)
		w.log.Warn("device offline", "device", dev.ID, "block", blk.Name, "reason", out.Reason,
			"attempts", out.Attempts, "err", out.Err, "timeout", w.cfg.Timeout,
			"failed_cycles", w.cfg.OfflineAfterCycles)
	} else if st.Failing() {
		w.log.Debug("poll cycle failed", "device", dev.ID, "block", blk.Name, "reason", out.Reason)
	}
	if st.State() == quality.StateOffline {
		w.markOffline(dev, now)
	}
}

// markOffline flips the cache and metrics of an offline device.
func (w *Worker) markOffline(dev *registry.Device, now time.Time) {
	w.cache.SetDeviceComm(dev.ID, model.QualityCommFail, now)
	// Tags never read so far have no entry to flip: create them as comm_fail.
	for _, bl := range dev.Blocks {
		iv := w.cfg.Fast
		if bl.Rate == config.RateSlow {
			iv = w.cfg.Slow
		}
		for _, tr := range bl.Tags {
			w.ensureCommFail(dev.ID, tr.Key, now, iv)
			if tr.LeadTag != "" {
				w.ensureCommFail(dev.ID, tr.LeadTag, now, iv)
			}
		}
	}
	metrics.DeviceOnline.WithLabelValues(dev.ID).Set(0)
}

func (w *Worker) ensureCommFail(dev, key string, at time.Time, iv time.Duration) {
	if _, ok := w.cache.Get(dev, key, at); !ok {
		w.cache.Set(dev, key, live.Entry{Quality: model.QualityCommFail, Time: at, Interval: iv})
	}
}

// commFailCounters returns nil-valued comm_fail counter rows for blk when it
// is a slow block, so gaps in the energy series are explicit.
func (w *Worker) commFailCounters(dev *registry.Device, blk *registry.Block, at time.Time) model.Batch {
	var b model.Batch
	if blk.Rate != config.RateSlow {
		return b
	}
	for _, tr := range blk.Tags {
		if tr.Counter {
			b.Counters = append(b.Counters, model.CounterReading{
				Time: at, DeviceID: dev.ID, TagKey: tr.Key, Quality: model.QualityCommFail,
			})
		}
	}
	return b
}

// logConfigErr logs a non-comm read error once per configErrLogEvery per block.
func (w *Worker) logConfigErr(dev *registry.Device, blk *registry.Block, out Outcome) {
	w.logLimited(dev.ID+"\x00"+blk.Name, "block read error (config_error)",
		"device", dev.ID, "block", blk.Name, "err", out.Err, "config_error_tags", out.ConfigErrorTags)
}

func (w *Worker) logDecodeErr(dev *registry.Device, blk *registry.Block, tag string, err error) {
	w.logLimited(dev.ID+"\x00"+blk.Name+"\x00"+tag, "tag decode error (config_error)",
		"device", dev.ID, "block", blk.Name, "tag", tag, "err", err)
}

func (w *Worker) logLimited(key, msg string, args ...any) {
	now := time.Now()
	if last, ok := w.lastCfgLg[key]; ok && now.Sub(last) < configErrLogEvery {
		return
	}
	w.lastCfgLg[key] = now
	w.log.Error(msg, args...)
}
