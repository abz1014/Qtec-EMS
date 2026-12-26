package poller

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"math/big"
	"slices"
	"strconv"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/decode"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/live"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
)

// A silent meter holds its other reads until its main read works again (owner answer 3 of 2026-12-26).
// Everything here runs in virtual time (testing/synctest): a bubble starts at a full minute, and the
// faults depend only on the time of the request, so every run is exact and repeatable.

// Wire start addresses of the PM5500 blocks.
const (
	addrBasic  uint16 = 2999
	addrEnergy uint16 = 3203
	addrDemand uint16 = 3763
	addrTHDA   uint16 = 21299
	addrTHDB   uint16 = 21337
	addrFast2  uint16 = 100 // a second fast block, only in test 11
)

var slowAddrs = []uint16{addrEnergy, addrDemand, addrTHDA, addrTHDB}

// pmBlocks mirrors the block layout of schneider_pm5500, with one counter tag, so that a later tag change
// in the template does not move the recorded checksum.
func pmBlocks() []*registry.Block {
	counter := registry.TagRef{Key: "e", Words: 4, Spec: decode.TagSpec{Type: model.Int64, Counter: big.NewRat(1, 1)}, Unit: "Wh", Counter: true}
	mk := func(name string, start, count uint16, rate config.Rate, tags ...registry.TagRef) *registry.Block {
		return &registry.Block{Name: name, FC: 3, Start1: start + 1, WireStart: start, Count: count, Rate: rate, Tags: tags}
	}
	return []*registry.Block{
		mk("basic", addrBasic, 112, config.RateFast),
		mk("energy", addrEnergy, 48, config.RateSlow, counter),
		mk("demand", addrDemand, 8, config.RateSlow),
		mk("thd_a", addrTHDA, 36, config.RateSlow),
		mk("thd_b", addrTHDB, 2, config.RateSlow),
	}
}

func unitName(u uint8) string { return "u" + strconv.Itoa(int(u)) }

// pmLine is n meters (units 1..n) on one connection.
func pmLine(n int, blocks []*registry.Block) registry.Connection {
	c := registry.Connection{Config: config.Connection{ID: "t-silent-line"}}
	for i := 1; i <= n; i++ {
		c.Devices = append(c.Devices, &registry.Device{ID: unitName(uint8(i)), UnitID: uint8(i), Blocks: blocks, Enabled: true,
			WordOrder: model.BigEndian})
	}
	return c
}

type scriptReq struct {
	at           time.Time
	unit         uint8
	start, count uint16
	err          error
}

// scriptReader is one line: fault decides per request; a timeout holds the line for the whole timeout.
type scriptReader struct {
	mu      sync.Mutex
	latency func(start, count uint16) time.Duration
	timeout time.Duration
	fault   func(unit uint8, start uint16, at time.Time) error
	log     []scriptReq
}

func (r *scriptReader) ReadRegisters(ctx context.Context, unit uint8, _ driver.FunctionCode, start, count uint16) ([]uint16, error) {
	at := time.Now()
	r.mu.Lock()
	var err error
	if r.fault != nil {
		err = r.fault(unit, start, at)
	}
	r.log = append(r.log, scriptReq{at, unit, start, count, err})
	r.mu.Unlock()
	d := r.latency(start, count)
	switch err {
	case driver.ErrTimeout:
		d = r.timeout
	case driver.ErrConnection:
		return nil, err
	}
	select {
	case <-time.After(d):
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if err != nil {
		return nil, err
	}
	return make([]uint16, count), nil
}

func (r *scriptReader) Close() error { return nil }

func tcpLatency(uint16, uint16) time.Duration { return 10 * time.Millisecond }

// serialLatency is 19200 baud 8E1: request and answer bytes plus 5 ms in the meter.
func serialLatency(_, count uint16) time.Duration {
	return time.Duration(13+2*int(count))*11*time.Second/19200 + 5*time.Millisecond
}

// endSlack keeps the end of a run off the instant at which reads fall due: a tie would make the last
// read of a run a matter of chance.
const endSlack = 337 * time.Microsecond

// lineRun is one run of a worker against a scripted line.
type lineRun struct {
	n      int
	blocks []*registry.Block // nil = PM5500
	serial bool
	phase  time.Duration // start of the worker after the full minute: where the 2 s reads fall
	dur    time.Duration // end of the run, from the full minute the bubble starts at
	fault  func(t0 time.Time) func(unit uint8, start uint16, at time.Time) error
}

type lineResult struct {
	t0   time.Time
	reqs []scriptReq
	sink *recSink
}

func (o lineRun) run(t *testing.T) lineResult {
	t.Helper()
	var res lineResult
	synctest.Test(t, func(t *testing.T) {
		res.t0 = time.Now()
		blocks := o.blocks
		if blocks == nil {
			blocks = pmBlocks()
		}
		rd := &scriptReader{latency: tcpLatency, timeout: time.Second}
		cfg := WorkerConfig{Fast: 2 * time.Second, Slow: time.Minute, Retries: 2, Timeout: time.Second,
			InterRequestDelay: 20 * time.Millisecond}
		if o.serial {
			rd.latency = serialLatency
			cfg.OfflineProbeInterval = config.DefaultRS485OfflineProbeInterval
		}
		if o.fault != nil {
			rd.fault = o.fault(res.t0)
		}
		res.sink = &recSink{}
		w := NewWorker(pmLine(o.n, blocks), rd, live.New(100), quality.NewCounterTracker(), res.sink, cfg, nil)
		time.Sleep(o.phase)
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan error, 1)
		go func() { done <- w.Run(ctx) }()
		time.Sleep(o.dur - o.phase + endSlack)
		cancel()
		require.NoError(t, <-done)
		res.reqs = rd.log
	})
	return res
}

func sec(s float64) time.Duration { return time.Duration(s * float64(time.Second)) }

// silence makes the given units (none = all) time out from `from` until `to`.
func silence(from, to time.Duration, units ...uint8) func(time.Time) func(uint8, uint16, time.Time) error {
	return func(t0 time.Time) func(uint8, uint16, time.Time) error {
		return func(unit uint8, _ uint16, at time.Time) error {
			d := at.Sub(t0)
			if d >= from && d < to && (len(units) == 0 || slices.Contains(units, unit)) {
				return driver.ErrTimeout
			}
			return nil
		}
	}
}

// deadBlocks makes the given blocks of one unit never answer.
func deadBlocks(unit uint8, err error, starts ...uint16) func(time.Time) func(uint8, uint16, time.Time) error {
	return func(time.Time) func(uint8, uint16, time.Time) error {
		return func(u uint8, start uint16, _ time.Time) error {
			if u == unit && slices.Contains(starts, start) {
				return err
			}
			return nil
		}
	}
}

// goodReads returns the times (from t0) of the successful reads of one block of one unit.
func (r lineResult) goodReads(unit uint8, start uint16) []time.Duration {
	var out []time.Duration
	for _, q := range r.reqs {
		if q.unit == unit && q.start == start && q.err == nil {
			out = append(out, q.at.Sub(r.t0))
		}
	}
	return out
}

func anyIn(ts []time.Duration, from, to time.Duration) bool {
	return slices.ContainsFunc(ts, func(d time.Duration) bool { return d >= from && d < to })
}

func (r lineResult) firstEvent(kind string) (time.Duration, bool) {
	ev := r.sink.events(kind, "")
	if len(ev) == 0 {
		return 0, false
	}
	return ev[0].Time.Sub(r.t0), true
}

// worstSilence moves the start of an endless silence over the two seconds before the full minute, for
// several positions of the 2 s reads, and returns the latest first comm_fail and line_down after it.
func worstSilence(t *testing.T, n int) (firstOffline, lineDown time.Duration) {
	t.Helper()
	for _, phase := range []float64{0, 0.5, 1, 1.5, 1.9} {
		for i := range 21 {
			from := sec(58 + float64(i)/10)
			r := lineRun{n: n, phase: sec(phase), dur: from + sec(float64(n)*25+30), fault: silence(from, time.Hour)}.run(t)
			off, ok := r.firstEvent(model.EventCommFail)
			require.True(t, ok, "offline")
			firstOffline = max(firstOffline, off-from)
			if n > 1 {
				down, ok := r.firstEvent(model.EventLineDown)
				require.True(t, ok, "line down")
				lineDown = max(lineDown, down-from)
			} else {
				assert.Empty(t, r.sink.events(model.EventLineDown, ""))
			}
		}
	}
	return firstOffline, lineDown
}

// Test 1.
func TestSilentLineGoesDownWithoutTheMinuteBlocks(t *testing.T) {
	for _, n := range []int{10, 12, 20} {
		t.Run(strconv.Itoa(n), func(t *testing.T) {
			off, down := worstSilence(t, n)
			t.Logf("meters=%d worst first offline=%s line down=%s", n, off, down)
			assert.LessOrEqual(t, down, time.Duration(n)*12*time.Second+3*time.Second)
		})
	}
}

// Test 2.
func TestOneSilentMeterIsOfflineSoon(t *testing.T) {
	off, _ := worstSilence(t, 1)
	t.Logf("meters=1 worst offline=%s", off)
	assert.LessOrEqual(t, off, 15*time.Second)
}

// Test 3. The silence starts just before the minute, so the first read to time out is a minute block.
func TestSilentMeterIsAskedOnlyItsMainBlock(t *testing.T) {
	r := lineRun{n: 4, phase: time.Second, dur: sec(200), fault: silence(sec(59.9), sec(150), 2)}.run(t)
	var after []uint16
	first := -1
	for i, q := range r.reqs {
		if q.unit != 2 {
			continue
		}
		if first < 0 && q.err != nil {
			first = i
			require.NotEqual(t, addrBasic, q.start, "the case needs a minute block to time out first")
		}
		if first >= 0 && q.err != nil && q.start != r.reqs[first].start {
			after = append(after, q.start)
		}
	}
	require.GreaterOrEqual(t, first, 0)
	require.NotEmpty(t, after)
	for _, a := range after {
		assert.Equal(t, addrBasic, a, "nothing but the main block while the meter is silent")
	}
}

// everyMinute asserts a good read of the block in every whole minute of the run.
func everyMinute(t *testing.T, r lineResult, unit uint8, start uint16, minutes int) {
	t.Helper()
	ts := r.goodReads(unit, start)
	for m := range minutes {
		assert.True(t, anyIn(ts, time.Duration(m)*time.Minute, time.Duration(m+1)*time.Minute),
			"unit %d block %d not read in minute %d", unit, start, m)
	}
}

func (r lineResult) tries(unit uint8, start uint16) (n int) {
	for _, q := range r.reqs {
		if q.unit == unit && q.start == start {
			n++
		}
	}
	return n
}

// Test 4.
func TestMeterWithOneDeadBlockStaysOnline(t *testing.T) {
	for _, dead := range slowAddrs {
		for _, serial := range []bool{false, true} {
			t.Run(fmt.Sprintf("%d serial=%t", dead, serial), func(t *testing.T) {
				r := lineRun{n: 4, serial: serial, phase: sec(0.5), dur: 10 * time.Minute,
					fault: deadBlocks(2, driver.ErrTimeout, dead)}.run(t)
				assert.Empty(t, r.sink.events(model.EventCommFail, ""))
				for u := uint8(1); u <= 4; u++ {
					for _, a := range append([]uint16{addrBasic}, slowAddrs...) {
						if u != 2 || a != dead {
							everyMinute(t, r, u, a, 10)
						}
					}
				}
				// one read a minute (3 tries), one extra at its first failure
				assert.LessOrEqual(t, r.tries(2, dead), (10+1)*3)
				assert.GreaterOrEqual(t, r.tries(2, dead), 10*3)
			})
		}
	}
}

// Test 5.
func TestThreeDeadBlocksDoNotStarveTheFourth(t *testing.T) {
	for _, good := range slowAddrs {
		t.Run(strconv.Itoa(int(good)), func(t *testing.T) {
			var dead []uint16
			for _, a := range slowAddrs {
				if a != good {
					dead = append(dead, a)
				}
			}
			r := lineRun{n: 2, phase: sec(0.5), dur: 15 * time.Minute, fault: deadBlocks(2, driver.ErrTimeout, dead...)}.run(t)
			assert.Empty(t, r.sink.events(model.EventCommFail, ""))
			everyMinute(t, r, 2, good, 15)
			everyMinute(t, r, 2, addrBasic, 15)
			for _, a := range dead {
				assert.LessOrEqual(t, r.tries(2, a), (15+1)*3, "block %d", a)
				assert.GreaterOrEqual(t, r.tries(2, a), 15*3, "block %d", a)
			}
		})
	}
}

// energyRows are the counter rows of one unit, as (time from t0, good).
func (r lineResult) energyRows(unit uint8) (at []time.Duration, good []bool) {
	for _, c := range r.sink.counters(unitName(unit)) {
		at = append(at, c.Time.Sub(r.t0))
		good = append(good, c.Quality == model.QualityGood)
	}
	return at, good
}

// Test 6.
func TestSixSecondSilenceAtTheMinuteCostsNoEnergyMinute(t *testing.T) {
	for _, serial := range []bool{false, true} {
		for _, phase := range []float64{0, 0.5, 1.9} {
			for _, from := range []float64{59.5, 60, 60.05} {
				t.Run(fmt.Sprintf("serial=%t phase=%v from=%v", serial, phase, from), func(t *testing.T) {
					r := lineRun{n: 4, serial: serial, phase: sec(phase), dur: 4 * time.Minute,
						fault: silence(sec(from), sec(from+6))}.run(t)
					for u := uint8(1); u <= 4; u++ {
						at, good := r.energyRows(u)
						last := time.Duration(-1)
						for i := range at {
							if !good[i] {
								continue
							}
							if last >= 0 {
								assert.Less(t, at[i]-last, 80*time.Second, "unit %d: good row at %s after %s", u, at[i], last)
							}
							last = at[i]
						}
						assert.Greater(t, last, 3*time.Minute, "unit %d", u)
					}
				})
			}
		}
	}
}

// Test 7. One or two rounds of the main block fail around the full minute, then the meter answers: what was
// held or left out is read at once, not at the next minute.
func TestHeldAndSkippedBlocksAreReadWhenTheMainReadWorks(t *testing.T) {
	for _, rounds := range []int{1, 2} {
		for _, phase := range []float64{0, 0.5, 1.9} {
			for _, from := range []float64{59.5, 60, 60.05} {
				t.Run(fmt.Sprintf("rounds=%d phase=%v from=%v", rounds, phase, from), func(t *testing.T) {
					failed := func(t0 time.Time) func(uint8, uint16, time.Time) error {
						main := 0 // timed-out requests of the main block
						return func(_ uint8, start uint16, at time.Time) error {
							if at.Sub(t0) < sec(from) || main >= rounds*3 {
								return nil
							}
							if start == addrBasic {
								main++
							}
							return driver.ErrTimeout
						}
					}
					r := lineRun{n: 1, phase: sec(phase), dur: sec(119), fault: failed}.run(t)
					assert.Empty(t, r.sink.events(model.EventCommFail, ""))
					for _, a := range slowAddrs {
						assert.True(t, anyIn(r.goodReads(1, a), sec(60), sec(60+float64(rounds)*3+10)),
							"block %d read in the minute of the silence, soon after it: %v", a, r.goodReads(1, a))
					}
					at, good := r.energyRows(1)
					var minute []bool
					for i := range at {
						if at[i] >= time.Minute {
							minute = append(minute, good[i])
						}
					}
					require.NotEmpty(t, minute)
					assert.True(t, minute[len(minute)-1], "the minute ends with a good row: %v", minute)
					assert.LessOrEqual(t, len(minute), 2, "at most one empty row, then one good row: %v", minute)
				})
			}
		}
	}
}

// Test 8. Something answered: nothing is held, the next minute block follows the bad one directly.
func TestAnswersThatAreNotSilenceHoldNothing(t *testing.T) {
	for name, err := range map[string]error{
		"exception 02": &driver.ExceptionError{Code: 0x02},
		"exception 04": &driver.ExceptionError{Code: 0x04},
		"exception 0B": &driver.ExceptionError{Code: 0x0B},
		"crc":          driver.ErrCRC,
	} {
		t.Run(name, func(t *testing.T) {
			r := lineRun{n: 2, phase: sec(0.5), dur: 5 * time.Minute, fault: deadBlocks(1, err, addrDemand)}.run(t)
			checked := 0
			for i, q := range r.reqs[:len(r.reqs)-1] {
				if q.unit == 1 && q.start == addrDemand {
					if next := r.reqs[i+1]; next.start != addrDemand {
						assert.Equal(t, addrTHDA, next.start, "at %s", q.at.Sub(r.t0))
						assert.Equal(t, uint8(1), next.unit)
						checked++
					}
				}
			}
			assert.GreaterOrEqual(t, checked, 5)
		})
	}
}

// Test 9. The connection fails while blocks of a silent meter are held.
func TestConnectionErrorWhileABlockIsHeld(t *testing.T) {
	// unit 1 times out from just before the minute until its first minute read has had all its tries;
	// the connection then fails from `from` to `until`
	connErr := func(from, until time.Duration) func(time.Time) func(uint8, uint16, time.Time) error {
		return func(t0 time.Time) func(uint8, uint16, time.Time) error {
			return func(unit uint8, _ uint16, at time.Time) error {
				switch d := at.Sub(t0); {
				case d >= from && d < until:
					return driver.ErrConnection
				case unit == 1 && d >= sec(59.9) && d < sec(62.9):
					return driver.ErrTimeout
				}
				return nil
			}
		}
	}
	t.Run("long", func(t *testing.T) {
		r := lineRun{n: 5, phase: time.Second, dur: 5 * time.Minute, fault: connErr(sec(63.1), sec(100))}.run(t)
		down, ok := r.firstEvent(model.EventLineDown)
		require.True(t, ok)
		// attempts, not requests: the retries of one attempt are milliseconds apart, attempts a backoff apart
		attempts, last := 0, time.Time{}
		for _, q := range r.reqs {
			if q.err == driver.ErrConnection && !model.Trunc(q.at).After(r.t0.Add(down)) {
				if q.at.Sub(last) > 500*time.Millisecond {
					attempts++
				}
				last = q.at
			}
		}
		assert.Equal(t, 3, attempts, "three attempts, as today")
		for u := uint8(1); u <= 5; u++ {
			for _, a := range append([]uint16{addrBasic}, slowAddrs...) {
				assert.True(t, anyIn(r.goodReads(u, a), sec(100), sec(180)), "unit %d block %d", u, a)
			}
		}
	})
	t.Run("short", func(t *testing.T) {
		r := lineRun{n: 5, phase: time.Second, dur: 2 * time.Minute, fault: connErr(sec(63.1), sec(63.6))}.run(t)
		assert.Empty(t, r.sink.events(model.EventLineDown, ""))
		for _, a := range slowAddrs {
			assert.True(t, anyIn(r.goodReads(1, a), sec(63.6), sec(90)), "held block %d comes back: %v", a, r.goodReads(1, a))
		}
	})
}

// Test 11. A second fast block that is dead: the main block and the minute blocks keep their rate.
func TestDeadSecondFastBlock(t *testing.T) {
	blocks := pmBlocks()
	blocks = slices.Insert(blocks, 1, &registry.Block{Name: "fast2", FC: 3, Start1: addrFast2 + 1, WireStart: addrFast2,
		Count: 2, Rate: config.RateFast})
	r := lineRun{n: 2, blocks: blocks, phase: sec(0.5), dur: 10 * time.Minute,
		fault: deadBlocks(1, driver.ErrTimeout, addrFast2)}.run(t)
	assert.Empty(t, r.sink.events(model.EventCommFail, ""))
	for _, a := range append([]uint16{addrBasic}, slowAddrs...) {
		everyMinute(t, r, 1, a, 10)
	}
	main := r.goodReads(1, addrBasic)
	for i := 1; i < len(main); i++ {
		assert.LessOrEqual(t, main[i]-main[i-1], sec(3.5), "one timeout (3 s) between two main reads at most, at %s", main[i])
	}
}

// A block that the skip rule leaves out is marked to be read again only while its meter is failing, not
// yet offline, and only where the first block is fast. Looked at on the task itself: with a slow first
// block, and for an offline meter (all its slow blocks are read on its return), the reads hardly show it.
func TestWhichSkippedBlocksAreMarkedAgain(t *testing.T) {
	for _, tc := range []struct {
		name      string
		slowFirst bool
		failures  int
		again     bool
	}{
		{"failing meter", false, 1, true},
		{"offline meter", false, DefaultOfflineAfterCycles, false},
		{"first block slow", true, 1, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			blocks := pmBlocks()[:3] // basic, energy, demand
			if tc.slowFirst {
				blocks[0], blocks[1] = blocks[1], blocks[0]
			}
			conn := pmLine(1, blocks)
			w := NewWorker(conn, &scriptReader{latency: tcpLatency}, live.New(100), quality.NewCounterTracker(), &recSink{},
				WorkerConfig{}, nil)
			now := time.Now()
			w.sched = newScheduler(conn.Devices, DefaultFast, DefaultSlow, now)
			for range tc.failures {
				w.states["u1"].ObserveFailureCycle(ReasonTimeout, now, DefaultOfflineAfterCycles)
			}
			task := w.sched.pop()
			for task.blk.Name != "demand" { // a slow block that is not the first
				task = w.sched.pop()
			}
			w.runTask(context.Background(), task, now)
			assert.Equal(t, tc.again, task.again)
		})
	}
}

// Held blocks go back into the queue after a failed main read too. Demand stands before energy here, so
// that the energy block is the one held: its meter must still get an empty energy row in every minute.
func TestSilentMeterKeepsItsEmptyEnergyRows(t *testing.T) {
	blocks := pmBlocks()
	blocks[1], blocks[2] = blocks[2], blocks[1]
	r := lineRun{n: 1, blocks: blocks, phase: time.Second, dur: 6 * time.Minute, fault: silence(sec(59.9), time.Hour)}.run(t)
	require.Positive(t, r.tries(1, addrDemand))
	at, good := r.energyRows(1)
	for m := 1; m < 6; m++ {
		found := false
		for i := range at {
			if !good[i] && at[i] >= time.Duration(m)*time.Minute && at[i] < time.Duration(m+1)*time.Minute {
				found = true
			}
		}
		assert.True(t, found, "an empty energy row in minute %d: %v", m, at)
	}
}

// record writes every request, counter row and event of one run.
func record(w io.Writer, name string, r lineResult) {
	_, _ = fmt.Fprintf(w, "== %s\n", name)
	for _, q := range r.reqs {
		_, _ = fmt.Fprintf(w, "q %d %d %d %d\n", q.at.Sub(r.t0).Microseconds(), q.unit, q.start, q.count)
	}
	for _, b := range r.sink.batches {
		for _, c := range b.Counters {
			_, _ = fmt.Fprintf(w, "c %d %s %s %v %t\n", c.Time.Sub(r.t0).Milliseconds(), c.DeviceID, c.TagKey,
				c.Quality, c.Value != nil)
		}
		for _, e := range b.Events {
			dev := ""
			if e.DeviceID != nil {
				dev = *e.DeviceID
			}
			_, _ = fmt.Fprintf(w, "e %d %s %s %v\n", e.Time.Sub(r.t0).Milliseconds(), e.Kind, dev, e.Detail)
		}
	}
}

// unchangedSums are short checksums of the recording of each case, taken on main c934643d before the
// silent-meter rule. A healthy line, a slow but answering block, answers that are not silence, and a
// template whose first block is slow (test 10) must read and write exactly what they did then. A
// difference means that such a line now behaves differently: find out why. A value may only be replaced
// for a change that is meant to alter these reads or rows, and the pull request has to say so.
var unchangedSums = map[string]string{
	"tcp: 1 healthy":                         "f77be41dd7d9",
	"tcp: 2 healthy":                         "909b0dcdfc0f",
	"tcp: 3 healthy":                         "a6824950643e",
	"tcp: 4 healthy":                         "9caff263c821",
	"tcp: 5 healthy":                         "e8c51b42b7ea",
	"tcp: 6 healthy":                         "e47a1fa27c4f",
	"tcp: 7 healthy":                         "a6178d8035a6",
	"tcp: 8 healthy":                         "15842793aa92",
	"tcp: 9 healthy":                         "7fcf021b9293",
	"tcp: 10 healthy":                        "66601b5ec31c",
	"tcp: 11 healthy":                        "7b9d46a1ab41",
	"tcp: 12 healthy":                        "584b79236134",
	"tcp: 13 healthy":                        "4ff1d521e5b7",
	"tcp: 14 healthy":                        "6094ab84bbbd",
	"tcp: 15 healthy":                        "3d54ebaf5ab1",
	"tcp: 16 healthy":                        "f81aae0d6be5",
	"tcp: 17 healthy":                        "3555f0d0f6e7",
	"tcp: 18 healthy":                        "6631d9008e19",
	"tcp: 19 healthy":                        "77a454a3ae6e",
	"tcp: 20 healthy":                        "4c8cb0ad7cf9",
	"tcp: exception 02":                      "18980fde376d",
	"tcp: exception 04":                      "07a856fa0091",
	"tcp: exception 0B":                      "aaea464b009f",
	"tcp: slow block":                        "30e4789693de",
	"tcp: slow first block, dead block":      "50528cbc7e91",
	"tcp: slow first block, silent meter":    "4f3f0be1ce8e",
	"serial: 1 healthy":                      "85aa5d202b78",
	"serial: 2 healthy":                      "bae4bb8b49b6",
	"serial: 3 healthy":                      "245878c9185d",
	"serial: 4 healthy":                      "28c8661f9352",
	"serial: 5 healthy":                      "a8f43898c5d6",
	"serial: 6 healthy":                      "396fbf9fdb98",
	"serial: 7 healthy":                      "c9bbcb218005",
	"serial: 8 healthy":                      "b7d345a071c3",
	"serial: 9 healthy":                      "39fed083c125",
	"serial: 10 healthy":                     "5bd09cfd3760",
	"serial: 11 healthy":                     "25155c85d5f1",
	"serial: 12 healthy":                     "9d9bb7649f5d",
	"serial: 13 healthy":                     "fdd4cf439a2b",
	"serial: 14 healthy":                     "f522b199e074",
	"serial: 15 healthy":                     "2fadac225301",
	"serial: 16 healthy":                     "ec1fac706a71",
	"serial: 17 healthy":                     "e504b9fcef2c",
	"serial: 18 healthy":                     "4c1bf3c7c2bd",
	"serial: 19 healthy":                     "ea0c26b97f2b",
	"serial: 20 healthy":                     "0bc5e0c5d2db",
	"serial: exception 02":                   "b5364043d8de",
	"serial: exception 04":                   "cd15fd9491c2",
	"serial: exception 0B":                   "dccff548090c",
	"serial: slow block":                     "e4be435c1c51",
	"serial: slow first block, dead block":   "ebe312b04bbb",
	"serial: slow first block, silent meter": "719a90fffc12",
}

func TestHealthyLineReadsUnchanged(t *testing.T) {
	got := map[string]string{}
	check := func(name string, r lineResult) {
		h := sha256.New()
		record(h, name, r)
		got[name] = hex.EncodeToString(h.Sum(nil))[:12]
	}
	for _, serial := range []bool{false, true} {
		line := "tcp"
		if serial {
			line = "serial"
		}
		for n := 1; n <= 20; n++ {
			check(fmt.Sprintf("%s: %d healthy", line, n), lineRun{n: n, serial: serial, phase: sec(0.5), dur: 10 * time.Minute}.run(t))
		}
		// a slow block: answers after 0.9 s, inside the timeout
		check(line+": slow block", runSlowBlock(t, serial))
		for _, code := range []uint8{0x02, 0x04, 0x0B} {
			check(fmt.Sprintf("%s: exception %02X", line, code), lineRun{n: 12, serial: serial, phase: sec(0.5), dur: 10 * time.Minute,
				fault: deadBlocks(2, &driver.ExceptionError{Code: code}, addrDemand)}.run(t))
		}
		slowFirst := pmBlocks()
		slowFirst[0], slowFirst[1] = slowFirst[1], slowFirst[0]
		check(line+": slow first block, silent meter", lineRun{n: 4, serial: serial, blocks: slowFirst, phase: sec(0.5),
			dur: 10 * time.Minute, fault: silence(sec(59.9), sec(200), 2)}.run(t))
		check(line+": slow first block, dead block", lineRun{n: 4, serial: serial, blocks: slowFirst, phase: sec(0.5),
			dur: 10 * time.Minute, fault: deadBlocks(2, driver.ErrTimeout, addrDemand)}.run(t))
	}
	for name, sum := range got {
		assert.Equal(t, unchangedSums[name], sum, name)
	}
	assert.Len(t, got, len(unchangedSums))
}

func runSlowBlock(t *testing.T, serial bool) lineResult {
	t.Helper()
	blocks := pmBlocks()
	// the latency depends on the address, so the run is built here
	var res lineResult
	synctest.Test(t, func(t *testing.T) {
		res.t0 = time.Now()
		base := tcpLatency
		if serial {
			base = serialLatency
		}
		rd := &scriptReader{timeout: time.Second, latency: func(start, count uint16) time.Duration {
			if start == addrTHDA {
				return 900 * time.Millisecond
			}
			return base(start, count)
		}}
		res.sink = &recSink{}
		w := NewWorker(pmLine(12, blocks), rd, live.New(100), quality.NewCounterTracker(), res.sink,
			WorkerConfig{Retries: 2, InterRequestDelay: 20 * time.Millisecond}, nil)
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan error, 1)
		go func() { done <- w.Run(ctx) }()
		time.Sleep(10*time.Minute + endSlack)
		cancel()
		require.NoError(t, <-done)
		res.reqs = rd.log
	})
	return res
}
