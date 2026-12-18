package poller

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

// F-12a: offline after 3 failed cycles (answer 95), line/gateway-down event
// (answer 99) and the 30 s check of a down line.

const (
	cycFast    = 150 * time.Millisecond
	cycTimeout = 20 * time.Millisecond
)

func cycCfg() WorkerConfig {
	// OfflineAfterCycles left at 0: the worker default (3) is what is under test.
	return WorkerConfig{Fast: cycFast, Slow: time.Minute, Retries: 0, Timeout: cycTimeout}
}

func TestOfflineOnlyAfterThreeFailedCycles(t *testing.T) {
	conn := fiveMeterLine(t, "t-cycles")
	lr := newLineReader(2*time.Millisecond, cycTimeout)
	h := startWorker(t, conn, lr, cycCfg())
	time.Sleep(3 * cycFast)

	killed := time.Now()
	lr.setDead(14, true)
	require.Eventually(t, func() bool { return len(h.sink.events(model.EventCommFail, "mtr-14")) == 1 },
		5*time.Second, 5*time.Millisecond)
	// By the time it is marked offline, three cycles of the first block have failed.
	assert.GreaterOrEqual(t, len(lr.since(14, killed)), DefaultOfflineAfterCycles)
	e, ok := h.entry("mtr-14", "freq")
	require.True(t, ok)
	assert.Equal(t, model.QualityCommFail, e.Quality)
	assert.Empty(t, h.sink.events(model.EventCommFail, "mtr-10"))
}

func TestShortBlipDoesNotMarkOffline(t *testing.T) {
	conn := fiveMeterLine(t, "t-blip")
	lr := newLineReader(2*time.Millisecond, cycTimeout)
	h := startWorker(t, conn, lr, cycCfg())
	time.Sleep(3 * cycFast)

	// Two failed cycles, then the meter answers again.
	killed := time.Now()
	lr.setDead(14, true)
	require.Eventually(t, func() bool { return len(lr.since(14, killed)) >= 2 }, 5*time.Second, time.Millisecond)
	lr.setDead(14, false)
	time.Sleep(6 * cycFast)

	assert.Empty(t, h.sink.events(model.EventCommFail, "mtr-14"), "two failed cycles are not enough")
	assert.Empty(t, h.sink.events(model.EventCommRestored, "mtr-14"))
	assert.True(t, h.cache.DeviceOnline("mtr-14"))

	// The count restarts after a success: two more failed cycles are still not enough.
	again := time.Now()
	lr.setDead(14, true)
	require.Eventually(t, func() bool { return len(lr.since(14, again)) >= 2 }, 5*time.Second, time.Millisecond)
	lr.setDead(14, false)
	time.Sleep(4 * cycFast)
	assert.Empty(t, h.sink.events(model.EventCommFail, "mtr-14"))
}

func killAll(lr *lineReader, dead bool) {
	for _, u := range []uint8{10, 11, 12, 13, 14} {
		lr.setDead(u, dead)
	}
}

func TestLineDownAlarmEventWhenEveryMeterFails(t *testing.T) {
	conn := fiveMeterLine(t, "t-linedown")
	lr := newLineReader(2*time.Millisecond, cycTimeout)
	cfg := cycCfg()
	cfg.LineDownProbeInterval = 600 * time.Millisecond
	h := startWorker(t, conn, lr, cfg)
	time.Sleep(3 * cycFast)

	// Four of five dead: five meters are not all down, so no line event.
	for _, u := range []uint8{11, 12, 13, 14} {
		lr.setDead(u, true)
	}
	require.Eventually(t, func() bool { return len(h.sink.events(model.EventCommFail, "")) == 4 },
		5*time.Second, 5*time.Millisecond)
	time.Sleep(2 * cycFast)
	assert.Empty(t, h.sink.events(model.EventLineDown, ""))

	// The last one fails too: exactly one line_down for the connection.
	lr.setDead(10, true)
	require.Eventually(t, func() bool { return len(h.sink.events(model.EventLineDown, "")) == 1 },
		5*time.Second, 5*time.Millisecond)
	ev := h.sink.events(model.EventLineDown, "")[0]
	assert.Nil(t, ev.DeviceID, "service-level event")
	assert.Equal(t, "t-linedown", ev.Detail["connection"])
	assert.Len(t, ev.Detail["devices"], 5)
	assert.Len(t, h.sink.events(model.EventCommFail, ""), 5)

	// The whole line is checked about every LineDownProbeInterval, not every cycle.
	from := time.Now()
	time.Sleep(2500 * time.Millisecond)
	assert.LessOrEqual(t, len(lr.since(10, from)), 6, "backed off from 150 ms to 600 ms probes")
	assert.Len(t, h.sink.events(model.EventLineDown, ""), 1, "still one")

	// One meter comes back: line restored, once.
	lr.setDead(12, false)
	require.Eventually(t, func() bool { return len(h.sink.events(model.EventLineRestored, "")) == 1 },
		10*time.Second, 5*time.Millisecond)
	rv := h.sink.events(model.EventLineRestored, "")[0]
	assert.Equal(t, "t-linedown", rv.Detail["connection"])
	assert.Len(t, h.sink.events(model.EventCommRestored, "mtr-12"), 1)
	time.Sleep(3 * cycFast)
	assert.Len(t, h.sink.events(model.EventLineRestored, ""), 1)
	assert.Len(t, h.sink.events(model.EventLineDown, ""), 1)
}

func TestSingleMeterConnectionHasNoLineEvent(t *testing.T) {
	conn := fiveMeterLine(t, "t-single")
	conn.Devices = conn.Devices[:1]
	lr := newLineReader(2*time.Millisecond, cycTimeout)
	h := startWorker(t, conn, lr, cycCfg())
	time.Sleep(2 * cycFast)
	killAll(lr, true)
	require.Eventually(t, func() bool { return len(h.sink.events(model.EventCommFail, "mtr-10")) == 1 },
		5*time.Second, 5*time.Millisecond)
	time.Sleep(3 * cycFast)
	assert.Empty(t, h.sink.events(model.EventLineDown, ""), "one meter alone cannot tell a dead meter from a dead line")
}
