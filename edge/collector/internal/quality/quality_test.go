package quality

import (
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

func TestDeviceStateTransitions(t *testing.T) {
	t0 := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	s := NewDeviceState("mtr-10")
	require.Equal(t, StateUnknown, s.State())
	require.Nil(t, s.Observe(true, t0))
	require.True(t, s.Online())
	require.Nil(t, s.Observe(true, t0.Add(time.Second)))

	e := s.ObserveFailure("timeout", t0.Add(2*time.Second))
	require.NotNil(t, e)
	require.Equal(t, model.EventCommFail, e.Kind)
	require.Equal(t, "mtr-10", *e.DeviceID)
	require.Equal(t, "timeout", e.Detail["reason"])
	require.Equal(t, StateOffline, s.State())
	require.False(t, s.Online())
	for i := 0; i < 5; i++ {
		require.Nil(t, s.Observe(false, t0.Add(time.Duration(3+i)*time.Second)))
	}
	r := s.Observe(true, t0.Add(12*time.Second))
	require.NotNil(t, r)
	require.Equal(t, model.EventCommRestored, r.Kind)
	require.Equal(t, "mtr-10", *r.DeviceID)
	require.Equal(t, int64(10000), r.Detail["offline_ms"])
	require.Nil(t, s.Observe(true, t0.Add(13*time.Second)))

	// second outage emits again
	require.NotNil(t, s.Observe(false, t0.Add(14*time.Second)))
}

func TestDeviceStateUnknownToOffline(t *testing.T) {
	s := NewDeviceState("d")
	e := s.Observe(false, time.Now())
	require.NotNil(t, e)
	require.Equal(t, model.EventCommFail, e.Kind)
	require.Empty(t, e.Detail)
	require.Nil(t, s.Observe(false, time.Now()))
}

func TestCounterTracker(t *testing.T) {
	c := NewCounterTracker()
	at := time.Now()
	require.Nil(t, c.Observe("d", "e", 100, at))
	require.Nil(t, c.Observe("d", "e", 100, at))
	require.Nil(t, c.Observe("d", "e", 150, at))
	e := c.Observe("d", "e", 10, at)
	require.NotNil(t, e)
	require.Equal(t, model.EventCounterReset, e.Kind)
	require.Equal(t, "d", *e.DeviceID)
	require.Equal(t, map[string]any{"tag": "e", "prev": "150", "new": "10"}, e.Detail)
	require.Nil(t, c.Observe("d", "e", 11, at)) // baseline moved
	require.Nil(t, c.Observe("d2", "e", 1, at)) // independent key
}

func TestCounterSeed(t *testing.T) {
	c := NewCounterTracker()
	c.Seed(map[Key]int64{{"d", "e"}: 500})
	e := c.Observe("d", "e", 400, time.Now())
	require.NotNil(t, e)
	require.Equal(t, "500", e.Detail["prev"])
	require.Nil(t, c.Observe("d", "other", 1, time.Now()))
}

func TestConcurrentCounter(t *testing.T) {
	c := NewCounterTracker()
	var wg sync.WaitGroup
	for w := 0; w < 8; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			dev := fmt.Sprintf("d%d", w%4)
			for i := 0; i < 500; i++ {
				c.Observe(dev, "e", int64(i), time.Now())
				if i%50 == 0 {
					c.Seed(map[Key]int64{{dev, "x"}: int64(i)})
				}
			}
		}(w)
	}
	wg.Wait()
}

func TestObserveFailureCycleNeedsThreshold(t *testing.T) {
	s := NewDeviceState("d")
	t0 := time.Now()
	require.Nil(t, s.ObserveFailureCycle("timeout", t0, 3))
	require.True(t, s.Failing())
	require.Equal(t, StateUnknown, s.State())
	require.Nil(t, s.ObserveFailureCycle("timeout", t0, 3))
	ev := s.ObserveFailureCycle("timeout", t0, 3)
	require.NotNil(t, ev)
	require.Equal(t, model.EventCommFail, ev.Kind)
	require.Equal(t, StateOffline, s.State())
	require.False(t, s.Failing())
	require.Nil(t, s.ObserveFailureCycle("timeout", t0, 3), "already offline: no second event")

	// A success resets the count.
	require.NotNil(t, s.ObserveSuccess(t0.Add(time.Second)))
	require.Nil(t, s.ObserveFailureCycle("timeout", t0, 3))
	require.Nil(t, s.ObserveFailureCycle("timeout", t0, 3))
	require.Nil(t, s.ObserveSuccess(t0))
	require.False(t, s.Failing())
	require.Nil(t, s.ObserveFailureCycle("timeout", t0, 3))
	require.Nil(t, s.ObserveFailureCycle("timeout", t0, 3))
	require.NotNil(t, s.ObserveFailureCycle("timeout", t0, 3))

	// Threshold 1 is the old behaviour.
	one := NewDeviceState("e")
	require.NotNil(t, one.ObserveFailureCycle("", t0, 1))
}
