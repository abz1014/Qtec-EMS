package poller

import (
	"context"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/live"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/metrics"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
	"github.com/abz1014/Qtec-EMS/edge/collector/test/simserver"
)

const (
	testFast    = 200 * time.Millisecond
	testSlow    = time.Second
	testTimeout = 150 * time.Millisecond
	testRetries = 2
)

type recSink struct {
	mu      sync.Mutex
	batches []model.Batch
}

func (r *recSink) Enqueue(b model.Batch) {
	r.mu.Lock()
	r.batches = append(r.batches, b)
	r.mu.Unlock()
}

func (r *recSink) events(kind, dev string) []model.Event {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []model.Event
	for _, b := range r.batches {
		for _, e := range b.Events {
			if e.Kind == kind && (dev == "" || (e.DeviceID != nil && *e.DeviceID == dev)) {
				out = append(out, e)
			}
		}
	}
	return out
}

func (r *recSink) counters(dev string) []model.CounterReading {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []model.CounterReading
	for _, b := range r.batches {
		for _, c := range b.Counters {
			if dev == "" || c.DeviceID == dev {
				out = append(out, c)
			}
		}
	}
	return out
}

func loadConn(t *testing.T, id string) registry.Connection {
	t.Helper()
	cfg, err := config.Load("../../config/site.dev.yaml")
	require.NoError(t, err)
	reg, err := registry.Build(cfg)
	require.NoError(t, err)
	conn := reg.Connections[0]
	conn.Config.ID = id
	return conn
}

func startSim(t *testing.T, units ...uint8) *simserver.Server {
	t.Helper()
	sim, err := simserver.Start("127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(sim.Stop)
	for _, u := range units {
		simserver.LoadPM5500Defaults(sim, u)
	}
	return sim
}

func newReader(t *testing.T, sim *simserver.Server, timeout time.Duration) driver.Reader {
	t.Helper()
	addr := sim.Addr()
	i := strings.LastIndex(addr, ":")
	port, err := strconv.Atoi(addr[i+1:])
	require.NoError(t, err)
	r, err := driver.New(driver.Options{Type: "modbus_tcp", Host: addr[:i], Port: port, Timeout: timeout})
	require.NoError(t, err)
	return r
}

type harness struct {
	w      *Worker
	cache  *live.Cache
	sink   *recSink
	cancel context.CancelFunc
	done   chan error
}

func testCfg() WorkerConfig {
	// OfflineAfterCycles 1: these tests predate the 3-cycle rule and expect the first failure to count.
	return WorkerConfig{Fast: testFast, Slow: testSlow, Retries: testRetries, Timeout: testTimeout, OfflineAfterCycles: 1}
}

func startWorker(t *testing.T, conn registry.Connection, rd driver.Reader, cfg WorkerConfig) *harness {
	t.Helper()
	h := &harness{cache: live.New(100), sink: &recSink{}, done: make(chan error, 1)}
	h.w = NewWorker(conn, rd, h.cache, quality.NewCounterTracker(), h.sink, cfg, nil)
	ctx, cancel := context.WithCancel(context.Background())
	h.cancel = cancel
	go func() { h.done <- h.w.Run(ctx) }()
	t.Cleanup(h.stop)
	return h
}

func (h *harness) stop() {
	h.cancel()
	select {
	case err := <-h.done:
		_ = err
		h.done <- nil
	case <-time.After(5 * time.Second):
	}
}

func (h *harness) entry(dev, key string) (live.Entry, bool) {
	return h.cache.Get(dev, key, time.Now())
}

func (h *harness) waitGood(t *testing.T, dev, key string) {
	t.Helper()
	require.Eventually(t, func() bool {
		e, ok := h.entry(dev, key)
		return ok && e.Quality == model.QualityGood
	}, 5*time.Second, 10*time.Millisecond, "%s/%s good", dev, key)
}

func overrunCount(conn string) float64 {
	mfs, _ := metrics.Registry().Gather()
	for _, mf := range mfs {
		if mf.GetName() != "ems_poll_overrun_total" {
			continue
		}
		for _, m := range mf.GetMetric() {
			for _, l := range m.GetLabel() {
				if l.GetName() == "connection" && l.GetValue() == conn {
					return m.GetCounter().GetValue()
				}
			}
		}
	}
	return 0
}

func TestGatewayOneRequestInFlight(t *testing.T) {
	sim := startSim(t, 10, 11, 12, 13)
	conn := loadConn(t, "t-gw")
	require.Len(t, conn.Devices, 4)
	h := startWorker(t, conn, newReader(t, sim, testTimeout), testCfg())
	h.waitGood(t, "mtr-13", "freq")
	time.Sleep(1500 * time.Millisecond)
	h.stop()

	assert.Equal(t, 1, sim.MaxInFlight())
	assert.Zero(t, sim.WriteAttempts())
	units := map[uint8]int{}
	for _, r := range sim.Requests() {
		units[r.Unit]++
	}
	for _, u := range []uint8{10, 11, 12, 13} {
		assert.GreaterOrEqual(t, units[u], 5, "unit %d", u)
	}
}

func TestTwoDirectConnectionsRunInParallel(t *testing.T) {
	simA, simB := startSim(t, 10), startSim(t, 20)
	connA := loadConn(t, "t-direct-a")
	connA.Devices = connA.Devices[:1]
	connB := loadConn(t, "t-direct-b")
	d := *connB.Devices[0]
	d.ID, d.UnitID = "mtr-20", 20
	connB.Devices = []*registry.Device{&d}

	hA := startWorker(t, connA, newReader(t, simA, testTimeout), testCfg())
	hB := startWorker(t, connB, newReader(t, simB, testTimeout), testCfg())
	hA.waitGood(t, "mtr-10", "freq")
	hB.waitGood(t, "mtr-20", "freq")
	time.Sleep(1200 * time.Millisecond)
	hA.stop()
	hB.stop()

	assert.Equal(t, 1, simA.MaxInFlight())
	assert.Equal(t, 1, simB.MaxInFlight())
	win := func(sim *simserver.Server) map[int64]bool {
		m := map[int64]bool{}
		for _, r := range sim.Requests() {
			m[r.Time.UnixMilli()/int64(testFast/time.Millisecond)] = true
		}
		return m
	}
	a, b := win(simA), win(simB)
	both := 0
	for k := range a {
		if b[k] {
			both++
		}
	}
	assert.GreaterOrEqual(t, both, 4, "both servers are polled within the same 200 ms windows")
}

func TestCacheMatchesSimulator(t *testing.T) {
	sim := startSim(t, 10, 11, 12, 13)
	h := startWorker(t, loadConn(t, "t-cache"), newReader(t, sim, testTimeout), testCfg())
	for _, d := range []string{"mtr-10", "mtr-13"} {
		h.waitGood(t, d, "freq")
		h.waitGood(t, d, "e_act_del")
		h.waitGood(t, d, "p_dmd_peak")
		h.waitGood(t, d, "thd_i_a")
		h.waitGood(t, d, "thd_v_cn")
	}
	thd, _ := h.entry("mtr-10", "thd_i_a")
	require.NotNil(t, thd.Value)
	assert.InDelta(t, 8.0, *thd.Value, 1e-6) // simserver default (UNVERIFIED register)
	e, _ := h.entry("mtr-10", "freq")
	require.NotNil(t, e.Value)
	assert.InDelta(t, 50.0, *e.Value, 1e-9)
	assert.Equal(t, testFast, e.Interval)
	e, _ = h.entry("mtr-12", "v_an")
	assert.InDelta(t, 230.0, *e.Value, 1e-9)
	e, _ = h.entry("mtr-12", "pf_total")
	assert.InDelta(t, 0.92, *e.Value, 1e-6)
	e, ok := h.entry("mtr-12", "pf_total_lead")
	require.True(t, ok)
	require.NotNil(t, e.Value)
	assert.Equal(t, 0.0, *e.Value)
	assert.Equal(t, model.QualityGood, e.Quality)
	e, _ = h.entry("mtr-11", "e_act_del")
	require.NotNil(t, e.Int)
	assert.Equal(t, int64(1234567), *e.Int)
	assert.Equal(t, testSlow, e.Interval)
	e, _ = h.entry("mtr-11", "p_dmd_peak")
	assert.InDelta(t, 12.0, *e.Value, 1e-9)
	assert.True(t, h.cache.DeviceOnline("mtr-10"))
	assert.Empty(t, h.sink.events(model.EventCommFail, ""))
}

func TestSilentUnitCommFailAndRestore(t *testing.T) {
	sim := startSim(t, 10, 11, 12, 13)
	sim.SetSilentDuration(400 * time.Millisecond)
	conn := loadConn(t, "t-silent")
	h := startWorker(t, conn, newReader(t, sim, testTimeout), testCfg())
	for _, d := range []string{"mtr-10", "mtr-11", "mtr-12", "mtr-13"} {
		h.waitGood(t, d, "e_act_del")
		h.waitGood(t, d, "freq")
	}

	began := time.Now()
	sim.SetUnitMode(11, simserver.Silent)
	var failedAt time.Time
	require.Eventually(t, func() bool {
		e, ok := h.entry("mtr-11", "freq")
		if ok && e.Quality == model.QualityCommFail {
			failedAt = time.Now()
			return true
		}
		return false
	}, 5*time.Second, 5*time.Millisecond)
	// One fast cycle (4 requests) plus retries x timeout, with scheduling slack. Only a failed first
	// block counts as a failed cycle (F-12a), so when a slow block meets the silent meter first there is
	// one more failed read (retries x timeout) and one more cycle before it is marked offline.
	assert.Less(t, failedAt.Sub(began), 2*testFast+2*time.Duration(testRetries+1)*testTimeout+1500*time.Millisecond) // slack: CI runs this with -race on shared runners (2.28 s seen against 2.1 s)

	var v11 []string
	for _, b := range conn.Devices[1].Blocks {
		for _, tr := range b.Tags {
			v11 = append(v11, tr.Key)
		}
	}
	v11 = append(v11, "pf_total_lead")
	for _, k := range v11 {
		e, ok := h.entry("mtr-11", k)
		require.True(t, ok, k)
		assert.Equal(t, model.QualityCommFail, e.Quality, k)
		assert.Nil(t, e.Value, k)
		assert.Nil(t, e.Int, k)
	}
	for _, d := range []string{"mtr-10", "mtr-12", "mtr-13"} {
		e, _ := h.entry(d, "freq")
		assert.Equal(t, model.QualityGood, e.Quality, d)
	}

	// Stay offline for a while: still exactly one comm_fail, and only probes.
	sim.ResetRequests()
	require.Eventually(t, func() bool {
		for _, c := range h.sink.counters("mtr-11") {
			if c.Quality == model.QualityCommFail {
				return true
			}
		}
		return false
	}, 3*time.Second, 10*time.Millisecond, "explicit comm_fail counter rows")
	time.Sleep(700 * time.Millisecond)
	fails := h.sink.events(model.EventCommFail, "mtr-11")
	require.Len(t, fails, 1)
	assert.Equal(t, ReasonTimeout, fails[0].Detail["reason"])
	assert.Empty(t, h.sink.events(model.EventCommFail, "mtr-10"))
	probes := 0
	for _, r := range sim.Requests() {
		if r.Unit == 11 {
			probes++
			assert.Equal(t, uint16(3000), r.Addr, "offline device is only probed on its first block")
			assert.Equal(t, uint16(112), r.Qty)
		}
	}
	assert.Positive(t, probes)
	for _, c := range h.sink.counters("mtr-11") {
		if c.Quality == model.QualityCommFail {
			assert.Nil(t, c.Value)
		}
	}

	sim.SetUnitMode(11, simserver.Normal)
	require.Eventually(t, func() bool { return len(h.sink.events(model.EventCommRestored, "mtr-11")) > 0 },
		5*time.Second, 10*time.Millisecond)
	h.waitGood(t, "mtr-11", "freq")
	h.waitGood(t, "mtr-11", "pf_total_lead")
	time.Sleep(testFast)
	assert.Len(t, h.sink.events(model.EventCommRestored, "mtr-11"), 1)
	assert.Len(t, h.sink.events(model.EventCommFail, "mtr-11"), 1)
}

func TestSentinelIsBadValue(t *testing.T) {
	sim := startSim(t, 10, 11, 12, 13)
	sim.SetRaw(10, 3028, 0xFFC0, 0x0000) // v_an = 0xFFC00000
	h := startWorker(t, loadConn(t, "t-sentinel"), newReader(t, sim, testTimeout), testCfg())
	h.waitGood(t, "mtr-10", "v_bn")
	e, ok := h.entry("mtr-10", "v_an")
	require.True(t, ok)
	assert.Equal(t, model.QualityBadValue, e.Quality)
	assert.Nil(t, e.Value)
	e, _ = h.entry("mtr-11", "v_an")
	assert.Equal(t, model.QualityGood, e.Quality)
	assert.True(t, h.cache.DeviceOnline("mtr-10"))
}

func TestCounterRowsPerSlowTick(t *testing.T) {
	sim := startSim(t, 10, 11, 12, 13)
	h := startWorker(t, loadConn(t, "t-counters"), newReader(t, sim, testTimeout), testCfg())
	h.waitGood(t, "mtr-13", "e_act_del")
	time.Sleep(2300 * time.Millisecond)
	h.stop()

	want := map[string]int64{"e_act_del": 1234567, "e_act_rec": 1000, "e_react_del": 345678, "e_react_rec": 2000, "e_app_del": 1500000, "e_app_rec": 1100, "e_app_sum": 1501100}
	for _, d := range []string{"mtr-10", "mtr-11", "mtr-12", "mtr-13"} {
		rows := h.sink.counters(d)
		perTag := map[string][]model.CounterReading{}
		seen := map[string]bool{}
		for _, r := range rows {
			perTag[r.TagKey] = append(perTag[r.TagKey], r)
			k := r.TagKey + r.Time.String()
			assert.False(t, seen[k], "duplicate row %s %s", d, k)
			seen[k] = true
			assert.Equal(t, model.QualityGood, r.Quality)
			require.NotNil(t, r.Value)
			assert.Equal(t, want[r.TagKey], *r.Value, r.TagKey)
			assert.Equal(t, r.Time, model.Trunc(r.Time))
		}
		require.Len(t, perTag, 7, d)
		n := len(perTag["e_act_del"])
		assert.InDelta(t, 3, n, 1.0, "slow ticks seen by %s", d)
		for k, rs := range perTag {
			assert.Len(t, rs, n, "%s/%s: one row per tag per slow tick", d, k)
		}
	}
	assert.Empty(t, h.sink.events(model.EventCounterReset, ""))
}

func TestCounterDecreaseEmitsReset(t *testing.T) {
	sim := startSim(t, 10, 11, 12, 13)
	h := startWorker(t, loadConn(t, "t-reset"), newReader(t, sim, testTimeout), testCfg())
	h.waitGood(t, "mtr-10", "e_act_del")
	sim.SetInt64(10, 3204, 1000)
	require.Eventually(t, func() bool { return len(h.sink.events(model.EventCounterReset, "mtr-10")) > 0 },
		4*time.Second, 20*time.Millisecond)
	time.Sleep(1200 * time.Millisecond)
	evs := h.sink.events(model.EventCounterReset, "")
	require.Len(t, evs, 1)
	assert.Equal(t, map[string]any{"tag": "e_act_del", "prev": "1234567", "new": "1000"}, evs[0].Detail)
	// The raw (decreased) value is still stored.
	found := false
	for _, r := range h.sink.counters("mtr-10") {
		if r.TagKey == "e_act_del" && r.Value != nil && *r.Value == 1000 {
			found = true
		}
	}
	assert.True(t, found)
}

func TestOverrunSkipsAheadWithoutBurst(t *testing.T) {
	sim := startSim(t, 10, 11, 12, 13)
	sim.SetDelay(100 * time.Millisecond) // 4 devices x 100 ms > 200 ms fast interval
	h := startWorker(t, loadConn(t, "t-overrun"), newReader(t, sim, testTimeout), testCfg())
	h.waitGood(t, "mtr-13", "freq")
	sim.ResetRequests()
	const span = 2 * time.Second
	time.Sleep(span)
	h.stop()

	assert.Positive(t, overrunCount("t-overrun"))
	assert.Equal(t, 1, sim.MaxInFlight())
	n := len(sim.Requests())
	// Strictly sequential at >= 100 ms each: never more than span/100ms requests (+1).
	assert.LessOrEqual(t, n, int(span/(100*time.Millisecond))+1)
	// A healthy run does not count overruns.
	sim2 := startSim(t, 10, 11, 12, 13)
	h2 := startWorker(t, loadConn(t, "t-nooverrun"), newReader(t, sim2, testTimeout), testCfg())
	h2.waitGood(t, "mtr-13", "freq")
	time.Sleep(600 * time.Millisecond)
	h2.stop()
	assert.Zero(t, overrunCount("t-nooverrun"))
}

func TestRunReturnsPromptlyOnCancel(t *testing.T) {
	sim := startSim(t, 10, 11, 12, 13)
	conn := loadConn(t, "t-cancel")
	rd := newReader(t, sim, 5*time.Second)
	h := startWorker(t, conn, rd, testCfg())
	h.waitGood(t, "mtr-10", "freq")

	// Cancel while a request to a silent unit is in flight.
	sim.SetUnitMode(10, simserver.Silent)
	sim.SetUnitMode(11, simserver.Silent)
	sim.SetUnitMode(12, simserver.Silent)
	sim.SetUnitMode(13, simserver.Silent)
	sim.SetSilentDuration(10 * time.Second)
	require.Eventually(t, func() bool {
		n := len(sim.Requests())
		time.Sleep(50 * time.Millisecond)
		return len(sim.Requests()) == n && n > 0
	}, 3*time.Second, 10*time.Millisecond)

	began := time.Now()
	h.cancel()
	select {
	case err := <-h.done:
		require.NoError(t, err)
	case <-time.After(2 * time.Second):
		t.Fatal("Run did not return")
	}
	h.done <- nil
	assert.Less(t, time.Since(began), time.Second)
	_, err := rd.ReadRegisters(context.Background(), 10, driver.FCReadHoldingRegisters, 0, 1)
	assert.ErrorIs(t, err, driver.ErrClosed, "Run closes the reader")
}

func TestHeartbeat(t *testing.T) {
	assert.True(t, Heartbeat().IsZero())
	assert.False(t, Alive(time.Second))
	sim := startSim(t, 10, 11, 12, 13)
	h := startWorker(t, loadConn(t, "t-hb"), newReader(t, sim, testTimeout), testCfg())
	h.waitGood(t, "mtr-10", "freq")
	assert.True(t, Alive(2*testFast))
	assert.WithinDuration(t, time.Now(), h.w.Heartbeat(), 2*testFast)
	h.stop()
	assert.True(t, Heartbeat().IsZero(), "no running worker")
}

// fakeReader fails with a connection error until ok is set.
type fakeReader struct {
	mu    sync.Mutex
	calls []time.Time
	ok    bool
}

func (f *fakeReader) ReadRegisters(_ context.Context, _ uint8, _ driver.FunctionCode, _, count uint16) ([]uint16, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, time.Now())
	if !f.ok {
		return nil, driver.ErrConnection
	}
	return make([]uint16, count), nil
}
func (f *fakeReader) Close() error { return nil }

func (f *fakeReader) times() []time.Time {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]time.Time(nil), f.calls...)
}

func TestReconnectBackoffDoublesAndResets(t *testing.T) {
	conn := loadConn(t, "t-backoff")
	conn.Devices = conn.Devices[:1]
	fr := &fakeReader{}
	cfg := WorkerConfig{Fast: 10 * time.Millisecond, Slow: time.Second, BackoffMin: 40 * time.Millisecond, BackoffMax: 160 * time.Millisecond}
	h := startWorker(t, conn, fr, cfg)

	require.Eventually(t, func() bool { return len(fr.times()) >= 6 }, 5*time.Second, 10*time.Millisecond)
	ts := fr.times()
	// Expected waits after failures 1..5: 40, 80, 160, 160, 160 ms.
	want := []time.Duration{40, 80, 160, 160, 160}
	for i, w := range want {
		gap := ts[i+1].Sub(ts[i])
		assert.GreaterOrEqual(t, gap, w*time.Millisecond-5*time.Millisecond, "gap %d", i)
		assert.Less(t, gap, w*time.Millisecond+120*time.Millisecond, "gap %d", i)
	}
	fails := h.sink.events(model.EventCommFail, "mtr-10")
	require.Len(t, fails, 1)
	assert.Equal(t, ReasonConnection, fails[0].Detail["reason"])
	assert.Equal(t, 0.0, overrunCount("t-backoff"), "waiting out a backoff is not an overrun")

	// Recovery: polling goes back to the normal cadence and the counter resets.
	fr.mu.Lock()
	fr.ok = true
	fr.mu.Unlock()
	require.Eventually(t, func() bool { return len(h.sink.events(model.EventCommRestored, "mtr-10")) == 1 },
		3*time.Second, 10*time.Millisecond)
	h.stop()
	assert.Equal(t, 0, h.w.connFails)
}

// A device that returns from offline must refresh its slow tags (demand) at
// once, not leave them comm_fail until the next slow tick.
func TestSlowTagsRefreshedOnRecovery(t *testing.T) {
	sim := startSim(t, 10, 11)
	conn := loadConn(t, "t-recover")
	cfg := testCfg()
	cfg.Slow = 5 * time.Second
	h := startWorker(t, conn, newReader(t, sim, testTimeout), cfg)
	h.waitGood(t, "mtr-11", "p_dmd_present")
	h.waitGood(t, "mtr-11", "freq")

	sim.SetUnitMode(11, simserver.Silent)
	require.Eventually(t, func() bool {
		e, ok := h.entry("mtr-11", "p_dmd_present")
		return ok && e.Quality == model.QualityCommFail
	}, 5*time.Second, 10*time.Millisecond)

	sim.SetUnitMode(11, simserver.Normal)
	require.Eventually(t, func() bool { return len(h.sink.events(model.EventCommRestored, "mtr-11")) > 0 },
		5*time.Second, 10*time.Millisecond)
	require.Eventually(t, func() bool {
		e, ok := h.entry("mtr-11", "p_dmd_present")
		return ok && e.Quality == model.QualityGood
	}, 2*time.Second, 10*time.Millisecond, "demand must recover well before the 5 s slow tick")
}
