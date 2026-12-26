package poller

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Test 12 of the silent-meter rule: hold, release and expediteAgain.
func TestSchedulerHoldReleaseAndExpediteAgain(t *testing.T) {
	start := time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC)
	devs := testDevices() // a and b: basic (fast), energy (slow)
	s := newScheduler(devs, 2*time.Second, time.Minute, start)
	aBasic, aEnergy, bBasic, bEnergy := s.pop(), s.pop(), s.pop(), s.pop()
	aEnergy.due, bEnergy.due = start.Add(time.Minute), start.Add(time.Minute)
	aBasic.due, bBasic.due = start.Add(2*time.Second), start.Add(2*time.Second)

	s.hold(aEnergy)
	s.hold(bEnergy)
	s.reschedule(aBasic, aBasic.due, 0, false)
	s.reschedule(bBasic, bBasic.due, time.Second, false)
	require.Equal(t, 2, s.len(), "held tasks are not queued")
	assert.True(t, aEnergy.again, "a held slow block is read again")

	s.release(devs[0])
	require.Equal(t, 3, s.len(), "only the released meter's tasks come back")
	assert.Equal(t, start.Add(time.Minute), aEnergy.due, "old due time kept")
	require.Len(t, s.held, 1)
	assert.Same(t, bEnergy, s.held[0])
	s.release(devs[0])
	assert.Equal(t, 3, s.len(), "released once")

	now := start.Add(5 * time.Second)
	s.release(devs[1])
	s.expediteAgain(devs[0], now)
	assert.Equal(t, now, aEnergy.due)
	assert.Equal(t, start.Add(time.Minute), bEnergy.due, "the other meter is untouched")

	aEnergy.again, aEnergy.due = false, start.Add(time.Minute)
	s.expediteAgain(devs[0], now)
	assert.Equal(t, start.Add(time.Minute), aEnergy.due, "only tasks marked again")

	bEnergy.due = start
	s.expediteAgain(devs[1], now)
	assert.Equal(t, start, bEnergy.due, "a task already due keeps its place")
}
