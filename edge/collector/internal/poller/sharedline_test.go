package poller

import (
	"context"
	"sort"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
)

// lineReader models one shared RS-485 line without hardware: a request to a
// healthy unit takes `latency`, a request to a dead unit holds the line for
// the whole `timeout` and then fails with ErrTimeout. The worker calls it from
// one goroutine, so requests are serial exactly as on the wire.
type lineReader struct {
	mu      sync.Mutex
	latency time.Duration
	timeout time.Duration
	dead    map[uint8]bool
	slowBad map[uint8]bool        // requests to this unit for any block but the first (wire address 2999) time out
	addrs   map[uint8][]uint16    // start address of every request, per unit
	connErr bool                  // every request fails at once with driver.ErrConnection (gateway unreachable)
	calls   map[uint8][]time.Time // start time of every request, per unit
	refused []time.Time           // start time of every request answered with the connection error
	attempt map[uint8]int
}

func newLineReader(latency, timeout time.Duration) *lineReader {
	return &lineReader{latency: latency, timeout: timeout, dead: map[uint8]bool{}, slowBad: map[uint8]bool{}, addrs: map[uint8][]uint16{},
		calls: map[uint8][]time.Time{}, attempt: map[uint8]int{}}
}

func (l *lineReader) setDead(unit uint8, dead bool) {
	l.mu.Lock()
	l.dead[unit] = dead
	l.mu.Unlock()
}

func (l *lineReader) setSlowBad(unit uint8, bad bool) {
	l.mu.Lock()
	l.slowBad[unit] = bad
	l.mu.Unlock()
}

func (l *lineReader) addrsOf(unit uint8) []uint16 {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]uint16(nil), l.addrs[unit]...)
}

func (l *lineReader) setConnErr(v bool) {
	l.mu.Lock()
	l.connErr = v
	l.mu.Unlock()
}

func (l *lineReader) ReadRegisters(ctx context.Context, unit uint8, _ driver.FunctionCode, start, count uint16) ([]uint16, error) {
	l.mu.Lock()
	l.calls[unit] = append(l.calls[unit], time.Now())
	l.attempt[unit]++
	l.addrs[unit] = append(l.addrs[unit], start)
	dead, connErr := l.dead[unit], l.connErr
	if connErr {
		l.refused = append(l.refused, l.calls[unit][len(l.calls[unit])-1])
	}
	if l.slowBad[unit] && start != 2999 {
		dead = true
	}
	l.mu.Unlock()
	d, err := l.latency, error(nil)
	if connErr {
		return nil, driver.ErrConnection
	}
	if dead {
		d, err = l.timeout, driver.ErrTimeout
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
func (l *lineReader) Close() error { return nil }

func (l *lineReader) refusals() []time.Time {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]time.Time(nil), l.refused...)
}

func (l *lineReader) since(unit uint8, from time.Time) []time.Time {
	l.mu.Lock()
	defer l.mu.Unlock()
	var out []time.Time
	for _, t := range l.calls[unit] {
		if !t.Before(from) {
			out = append(out, t)
		}
	}
	return out
}

func (l *lineReader) count(unit uint8) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.attempt[unit]
}

// fiveMeterLine is the dev connection grown to five meters (units 10..14).
func fiveMeterLine(t *testing.T, id string) registry.Connection {
	t.Helper()
	conn := loadConn(t, id)
	require.Len(t, conn.Devices, 4)
	extra := *conn.Devices[0]
	extra.ID, extra.UnitID = "mtr-14", 14
	conn.Devices = append(conn.Devices, &extra)
	return conn
}

// gaps returns the intervals between consecutive requests of one unit that
// start a poll of its first block, i.e. every Nth call; with a single fast
// block per cycle we simply use the spacing between calls spaced by more
// than half a fast interval (calls inside one cycle are back to back).
func cycleGaps(ts []time.Time, fast time.Duration) []time.Duration {
	sort.Slice(ts, func(i, j int) bool { return ts[i].Before(ts[j]) })
	var starts []time.Time
	for _, t := range ts {
		if len(starts) == 0 || t.Sub(starts[len(starts)-1]) > fast/2 {
			starts = append(starts, t)
		}
	}
	var g []time.Duration
	for i := 1; i < len(starts); i++ {
		g = append(g, starts[i].Sub(starts[i-1]))
	}
	return g
}

const (
	lineFast    = 400 * time.Millisecond
	lineTimeout = 300 * time.Millisecond
	// lineSlow is long on purpose: slow blocks are aligned to wall-clock multiples of it, and with one minute a
	// minute boundary inside a 6 s measurement made every meter read its 4 slow blocks at once (3 attempts each
	// for the dead one), which held the line for seconds and delayed the very first-block failure under test.
	lineSlow = 24 * time.Hour
)

func runDeadMeterLine(t *testing.T, probe time.Duration) (maxGap, avgGap time.Duration, lr *lineReader) {
	t.Helper()
	conn := fiveMeterLine(t, "t-line")
	lr = newLineReader(40*time.Millisecond, lineTimeout)
	cfg := WorkerConfig{Fast: lineFast, Slow: lineSlow, Retries: 2, Timeout: lineTimeout, OfflineProbeInterval: probe,
		OfflineAfterCycles: 1} // these tests measure probing, not the 3-cycle rule: with 3, a dead meter needs ~3 x 0.9 s to be marked
	h := startWorker(t, conn, lr, cfg)
	time.Sleep(3 * lineFast) // everybody healthy
	lr.setDead(14, true)
	require.Eventually(t, func() bool { return len(h.sink.events(model.EventCommFail, "mtr-14")) == 1 },
		5*time.Second, 10*time.Millisecond)
	time.Sleep(2 * lineFast)
	from := time.Now()
	time.Sleep(6 * time.Second)
	h.stop()
	var sum time.Duration
	n := 0
	for _, u := range []uint8{10, 11, 12, 13} {
		for _, g := range cycleGaps(lr.since(u, from), lineFast) {
			maxGap = max(maxGap, g)
			sum += g
			n++
		}
	}
	require.Positive(t, n)
	return maxGap, sum / time.Duration(n), lr
}

// Measured baseline (probe interval unset = today's behaviour).
func TestDeadMeterOnSharedLineBaseline(t *testing.T) {
	maxGap, avg, lr := runDeadMeterLine(t, 0)
	t.Logf("BASELINE healthy poll gap: avg=%s max=%s (fast=%s, timeout=%s); dead meter requests=%d",
		avg, maxGap, lineFast, lineTimeout, lr.count(14))
	// Documents today's behaviour: each probe of the dead meter holds the line
	// for a whole timeout and stretches the healthy meters' cycle.
	assert.Greater(t, avg, lineFast+40*time.Millisecond)
}

// With a probe interval the healthy meters keep their normal cadence. The
// baseline is measured in the same run, so a loaded runner inflates both.
func TestDeadMeterDoesNotSlowHealthyMeters(t *testing.T) {
	_, baseAvg, _ := runDeadMeterLine(t, 0)
	maxGap, avg, lr := runDeadMeterLine(t, 3*time.Second)
	t.Logf("baseline avg=%s; WITH probe=3s healthy poll gap: avg=%s max=%s; dead meter requests=%d",
		baseAvg, avg, maxGap, lr.count(14))
	assert.Less(t, avg, baseAvg-20*time.Millisecond, "clearly faster than without the probe interval")
	assert.Less(t, avg, lineFast+60*time.Millisecond)
	// A probe may delay one cycle by at most one request timeout, never more.
	assert.Less(t, maxGap, lineFast+lineTimeout+150*time.Millisecond)
}

// A dead meter is still probed (one request, no retries) and, once it answers
// again, goes back to the normal cadence with exactly one comm_restored.
func TestDeadMeterProbedSparselyThenRecovers(t *testing.T) {
	conn := fiveMeterLine(t, "t-line-rec")
	lr := newLineReader(40*time.Millisecond, lineTimeout)
	cfg := WorkerConfig{Fast: lineFast, Slow: lineSlow, Retries: 2, Timeout: lineTimeout, OfflineProbeInterval: time.Second,
		OfflineAfterCycles: 1}
	h := startWorker(t, conn, lr, cfg)
	time.Sleep(2 * lineFast)
	lr.setDead(14, true)
	require.Eventually(t, func() bool { return len(h.sink.events(model.EventCommFail, "mtr-14")) == 1 },
		5*time.Second, 10*time.Millisecond)
	from := time.Now()
	time.Sleep(3500 * time.Millisecond)
	probes := len(lr.since(14, from))
	assert.GreaterOrEqual(t, probes, 2, "still probed")
	assert.LessOrEqual(t, probes, 5, "about one probe per second, not one per 200 ms")

	lr.setDead(14, false)
	revived := time.Now()
	require.Eventually(t, func() bool { return len(h.sink.events(model.EventCommRestored, "mtr-14")) == 1 },
		10*time.Second, 10*time.Millisecond)
	// Back within one probe interval plus one cycle (generous slack for loaded runners).
	assert.Less(t, time.Since(revived), time.Second+lineFast+lineTimeout+time.Second)
	rs := time.Now()
	time.Sleep(1500 * time.Millisecond)
	h.stop()
	assert.GreaterOrEqual(t, len(lr.since(14, rs)), 5, "polled at the normal cadence again")
	assert.Len(t, h.sink.events(model.EventCommRestored, "mtr-14"), 1)
	assert.Len(t, h.sink.events(model.EventCommFail, "mtr-14"), 1)
	assert.Len(t, h.sink.events(model.EventCommFail, "mtr-10"), 0)
}
