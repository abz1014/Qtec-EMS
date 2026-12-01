package poller

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
)

func testDevices() []*registry.Device {
	mk := func(id string) *registry.Device {
		return &registry.Device{ID: id, Blocks: []*registry.Block{
			{Name: "basic", Rate: config.RateFast},
			{Name: "energy", Rate: config.RateSlow},
		}}
	}
	return []*registry.Device{mk("a"), mk("b")}
}

func TestSchedulerInitialOrder(t *testing.T) {
	start := time.Date(2026, 1, 1, 0, 0, 7, 0, time.UTC)
	s := newScheduler(testDevices(), 200*time.Millisecond, time.Minute, start)
	require.Equal(t, 4, s.len())
	var got []string
	for s.len() > 0 {
		tk := s.pop()
		assert.Equal(t, start, tk.due)
		got = append(got, tk.dev.ID+"/"+tk.blk.Name)
	}
	assert.Equal(t, []string{"a/basic", "a/energy", "b/basic", "b/energy"}, got)
}

func TestSchedulerFastKeepsPhase(t *testing.T) {
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	devs := testDevices()[:1]
	devs[0].Blocks = devs[0].Blocks[:1]
	s := newScheduler(devs, 200*time.Millisecond, time.Minute, start)
	tk := s.pop()
	over := s.reschedule(tk, start.Add(50*time.Millisecond), 200*time.Millisecond, false)
	assert.False(t, over)
	assert.Equal(t, start.Add(200*time.Millisecond), tk.due)
	// Late by less than one interval: still no overrun, no skipping.
	tk = s.pop()
	over = s.reschedule(tk, tk.due.Add(199*time.Millisecond), 200*time.Millisecond, false)
	assert.False(t, over)
	assert.Equal(t, start.Add(400*time.Millisecond), tk.due)
}

func TestSchedulerFastOverrunSkipsAhead(t *testing.T) {
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	devs := testDevices()[:1]
	devs[0].Blocks = devs[0].Blocks[:1]
	s := newScheduler(devs, 200*time.Millisecond, time.Minute, start)
	tk := s.pop()
	at := start.Add(1030 * time.Millisecond) // five intervals and a bit late
	over := s.reschedule(tk, at, 200*time.Millisecond, false)
	assert.True(t, over)
	assert.Equal(t, start.Add(1200*time.Millisecond), tk.due, "next slot on the original phase, after now")
	assert.True(t, tk.due.After(at))
}

func TestSchedulerSlowAligned(t *testing.T) {
	start := time.Date(2026, 1, 1, 10, 0, 47, 300_000_000, time.UTC)
	s := newScheduler(testDevices()[:1], 2*time.Second, time.Minute, start)
	s.pop() // basic
	tk := s.pop()
	require.Equal(t, "energy", tk.blk.Name)
	over := s.reschedule(tk, start, time.Minute, true)
	assert.False(t, over)
	assert.Equal(t, time.Date(2026, 1, 1, 10, 1, 0, 0, time.UTC), tk.due, "first aligned boundary")

	tk = s.pop()
	over = s.reschedule(tk, tk.due.Add(10*time.Millisecond), time.Minute, true)
	assert.False(t, over)
	assert.Equal(t, time.Date(2026, 1, 1, 10, 2, 0, 0, time.UTC), tk.due)

	tk = s.pop()
	at := tk.due.Add(3*time.Minute + 5*time.Second)
	over = s.reschedule(tk, at, time.Minute, true)
	assert.True(t, over)
	assert.Equal(t, time.Date(2026, 1, 1, 10, 6, 0, 0, time.UTC), tk.due, "skips to the next boundary, no catch-up")
}
