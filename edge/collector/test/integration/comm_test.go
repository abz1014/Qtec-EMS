package integration

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/test/simserver"
)

// Scenario 2: one gateway connection is polled strictly one request at a time
// (four units share it), while two direct connections to two simulators are
// polled in parallel with each other.
func TestGatewayOneInFlightDirectParallel(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	gw := e.startSim(unitRange(10, 4)...)
	b := e.startSim(10)
	c := e.startSim(10)
	// A response delay makes overlapping requests observable: with a gateway
	// that serves one request at a time, concurrency would show as MaxInFlight > 1.
	const gwDelay, directDelay = 10 * time.Millisecond, 40 * time.Millisecond
	gw.SetDelay(gwDelay)
	b.SetDelay(directDelay)
	c.SetDelay(directDelay)

	cfg := e.baseConfig(gw)
	addDirect(cfg, "direct-b", b)
	addDirect(cfg, "direct-c", c)
	devs := deviceIDs(cfg)
	require.Len(t, devs, 6)
	r := e.start(cfg)
	e.waitLive(60*time.Second, devs, 4)
	r.stop()

	// Gateway: exactly one request in flight at any time, spaced by at least the delay,
	// and all four units were polled.
	assert.Equal(t, 1, gw.MaxInFlight(), "a gateway connection must never have two requests in flight")
	perUnit := map[uint8]int{}
	reqs := gw.Requests()
	for i, rq := range reqs {
		perUnit[rq.Unit]++
		if i > 0 {
			assert.GreaterOrEqual(t, rq.Time.Sub(reqs[i-1].Time), gwDelay-time.Millisecond,
				"request %d started before the previous one finished", i)
		}
	}
	for _, u := range unitRange(10, 4) {
		assert.GreaterOrEqual(t, perUnit[u], 15, "unit %d polled too rarely", u)
	}

	// Direct connections: one connection each (so one in flight each) ...
	assert.Equal(t, 1, b.MaxInFlight())
	assert.Equal(t, 1, c.MaxInFlight())
	// ... but polled concurrently with each other: most of b's requests start
	// while a request of c is still being served (within the response delay).
	overlapping := 0
	bReqs, cReqs := b.Requests(), c.Requests()
	for _, rb := range bReqs {
		for _, rc := range cReqs {
			if d := rb.Time.Sub(rc.Time); d > -directDelay && d < directDelay {
				overlapping++
				break
			}
		}
	}
	assert.GreaterOrEqual(t, len(bReqs), 15)
	assert.GreaterOrEqual(t, len(cReqs), 15)
	assert.GreaterOrEqual(t, overlapping, 10, "direct connections should be polled in parallel (b=%d requests, c=%d)",
		len(bReqs), len(cReqs))
	assert.Zero(t, e.badRows(), "no read failed")
}

// Scenario 4: a unit that stops answering gets a comm_fail event and explicit
// comm_fail rows within one poll cycle, the other units are unaffected, and
// when it answers again a comm_restored event follows.
func TestCommFailAndRestore(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	sim := e.startSim(unitRange(10, 4)...)
	sim.SetSilentDuration(500 * time.Millisecond)
	cfg := e.baseConfig(sim)
	devs := deviceIDs(cfg)
	healthy := []string{"mtr-10", "mtr-12", "mtr-13"}
	r := e.start(cfg)
	e.waitLive(40*time.Second, devs, 2)

	// One cycle is the fast interval plus the retry budget (about 0.5 s with
	// 150 ms timeouts and one retry); allow generous slack for loaded CI hosts.
	const cycle = 3 * time.Second

	failAt := time.Now()
	sim.SetUnitMode(11, simserver.Silent)
	eventually(t, 15*time.Second, "comm_fail event for mtr-11", func() bool {
		return len(e.events(model.EventCommFail, "mtr-11")) >= 1
	})
	fail := e.events(model.EventCommFail, "mtr-11")[0]
	assert.Less(t, fail.Time.Sub(failAt), cycle, "comm_fail should follow within one cycle")
	assert.GreaterOrEqual(t, fail.Time.Sub(failAt), -time.Second)

	commFailCounters := func() int {
		return e.n(`SELECT count(*) FROM counter_reading c JOIN tag t ON t.id = c.tag_id
			WHERE t.device_id = 'mtr-11' AND c.quality = $1 AND c.value IS NULL`, int(model.QualityCommFail))
	}
	eventually(t, 15*time.Second, "NULL comm_fail counter rows for mtr-11", func() bool {
		return commFailCounters() >= 2*len(counterTags)
	})
	eventually(t, 15*time.Second, "comm_fail sample rows for mtr-11", func() bool {
		return e.sampleRows("mtr-11", int(model.QualityCommFail)) > 0
	})

	// The other units keep producing good data while mtr-11 is down.
	goodBefore := 0
	for _, d := range healthy {
		goodBefore += e.counterRows(d, 0)
	}
	eventually(t, 20*time.Second, "healthy units keep counting", func() bool {
		n := 0
		for _, d := range healthy {
			n += e.counterRows(d, 0)
		}
		return n >= goodBefore+2*len(healthy)*len(counterTags)
	})
	assert.Zero(t, e.badRows(healthy...), "healthy units must have no bad rows")
	for _, d := range healthy {
		assert.Empty(t, e.events(model.EventCommFail, d), d)
	}

	restoreAt := time.Now()
	sim.SetUnitMode(11, simserver.Normal)
	eventually(t, 15*time.Second, "comm_restored event for mtr-11", func() bool {
		return len(e.events(model.EventCommRestored, "mtr-11")) >= 1
	})
	restored := e.events(model.EventCommRestored, "mtr-11")[0]
	assert.Less(t, restored.Time.Sub(restoreAt), cycle, "comm_restored should follow within one cycle")
	assert.Greater(t, restored.Time, fail.Time)
	eventually(t, 15*time.Second, "good counter rows for mtr-11 after the restore", func() bool {
		return e.n(`SELECT count(*) FROM counter_reading c JOIN tag t ON t.id = c.tag_id
			WHERE t.device_id = 'mtr-11' AND c.quality = 0 AND c.time > $1`, restoreAt) >= len(counterTags)
	})
	r.stop()

	assert.Len(t, e.events(model.EventCommFail, "mtr-11"), 1, "exactly one comm_fail (no flapping)")
	assert.Len(t, e.events(model.EventCommRestored, "mtr-11"), 1, "exactly one comm_restored")
	assert.Len(t, e.events(model.EventCommFail, ""), 1, "only mtr-11 failed")
	assert.Zero(t, e.badRows(healthy...))
}
