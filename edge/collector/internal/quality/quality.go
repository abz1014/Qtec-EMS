// Package quality implements the per-device communication state machine and
// the counter-reset tracker.
package quality

import (
	"strconv"
	"sync"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

// State is the communication state of a device.
type State uint8

// Device states.
const (
	// StateUnknown is the initial state before any poll outcome.
	StateUnknown State = iota
	// StateOnline means the last poll succeeded.
	StateOnline
	// StateOffline means a comm_fail was emitted and no success has followed.
	StateOffline
)

// String returns the lower-case state name.
func (s State) String() string {
	switch s {
	case StateUnknown:
		return "unknown"
	case StateOnline:
		return "online"
	case StateOffline:
		return "offline"
	}
	return "invalid"
}

// DeviceState tracks one device's communication state. It is NOT safe for
// concurrent use: it is owned by the single worker polling the device.
type DeviceState struct {
	id        string
	state     State
	offlineAt time.Time
	fails     int // consecutive failed poll cycles since the last success
}

// NewDeviceState returns a DeviceState in the unknown state.
func NewDeviceState(deviceID string) *DeviceState {
	return &DeviceState{id: deviceID}
}

// State returns the current state.
func (s *DeviceState) State() State { return s.state }

// Online reports whether the device is in the online state.
func (s *DeviceState) Online() bool { return s.state == StateOnline }

func (s *DeviceState) event(kind string, at time.Time, detail map[string]any) *model.Event {
	id := s.id
	e := model.NewEvent(kind, &id, detail)
	e.Time = model.Trunc(at)
	return &e
}

// Observe records a poll outcome. It is a thin wrapper over ObserveSuccess and
// ObserveFailure (failure without a reason).
func (s *DeviceState) Observe(success bool, at time.Time) *model.Event {
	if success {
		return s.ObserveSuccess(at)
	}
	return s.ObserveFailure("", at)
}

// ObserveSuccess records a successful poll. unknown->online emits nothing;
// offline->online emits comm_restored with detail {"offline_ms": n}.
func (s *DeviceState) ObserveSuccess(at time.Time) *model.Event {
	prev := s.state
	s.state = StateOnline
	s.fails = 0
	if prev != StateOffline {
		return nil
	}
	ms := at.Sub(s.offlineAt).Milliseconds()
	if ms < 0 {
		ms = 0
	}
	return s.event(model.EventCommRestored, at, map[string]any{"offline_ms": ms})
}

// ObserveFailure records a failed poll. The first failure from unknown or
// online emits comm_fail (detail "reason" when reason is non-empty); further
// failures while offline emit nothing.
func (s *DeviceState) ObserveFailure(reason string, at time.Time) *model.Event {
	if s.state == StateOffline {
		return nil
	}
	s.state = StateOffline
	s.offlineAt = at
	detail := map[string]any{}
	if reason != "" {
		detail["reason"] = reason
	}
	return s.event(model.EventCommFail, at, detail)
}

// Failing reports whether the device has failed at least one poll cycle but is
// not yet offline (it is inside the grace period of ObserveFailureCycle).
func (s *DeviceState) Failing() bool { return s.state != StateOffline && s.fails > 0 }

// ObserveFailureCycle records one failed poll cycle (F-12a, answer 95). The
// device goes offline, with the same comm_fail event as ObserveFailure, only
// when threshold consecutive cycles have failed; any success resets the
// count. Failures before that return nil. A threshold below 1 behaves as 1.
func (s *DeviceState) ObserveFailureCycle(reason string, at time.Time, threshold int) *model.Event {
	if s.state == StateOffline {
		return nil
	}
	s.fails++
	if s.fails < threshold {
		return nil
	}
	return s.ObserveFailure(reason, at)
}

// Key identifies a counter tag.
type Key struct {
	Device, Tag string
}

// CounterTracker detects counter decreases. It is safe for concurrent use.
type CounterTracker struct {
	mu   sync.Mutex
	last map[Key]int64
}

// NewCounterTracker returns an empty tracker.
func NewCounterTracker() *CounterTracker {
	return &CounterTracker{last: map[Key]int64{}}
}

// Seed installs baselines (e.g. from the database at startup), overwriting
// any existing baseline for the same key.
func (c *CounterTracker) Seed(m map[Key]int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, v := range m {
		c.last[k] = v
	}
}

// Observe records a good counter value. With no baseline it becomes the
// baseline (nil). A value below the baseline yields a counter_reset event
// {tag, prev, new} (prev and new as decimal strings, to stay lossless); the baseline then moves to v. Otherwise the baseline is
// updated and nil is returned.
func (c *CounterTracker) Observe(dev, key string, v int64, at time.Time) *model.Event {
	k := Key{Device: dev, Tag: key}
	c.mu.Lock()
	prev, ok := c.last[k]
	c.last[k] = v
	c.mu.Unlock()
	if !ok || v >= prev {
		return nil
	}
	id := dev
	e := model.NewEvent(model.EventCounterReset, &id, map[string]any{
		"tag": key, "prev": strconv.FormatInt(prev, 10), "new": strconv.FormatInt(v, 10),
	})
	e.Time = model.Trunc(at)
	return &e
}
