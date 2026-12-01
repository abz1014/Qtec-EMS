package model

import (
	"time"

	"github.com/google/uuid"
)

// Event kinds emitted in Phase 2a.
const (
	// EventServiceStart is emitted when the collector starts.
	EventServiceStart = "service_start"
	// EventServiceStop is emitted when the collector stops.
	EventServiceStop = "service_stop"
	// EventCommFail is emitted once when a device goes offline.
	EventCommFail = "comm_fail"
	// EventCommRestored is emitted once when an offline device recovers.
	EventCommRestored = "comm_restored"
	// EventCounterReset is emitted when a counter value decreases.
	EventCounterReset = "counter_reset"
	// EventBlockSplit is emitted when a block read is split after an illegal-address exception.
	EventBlockSplit = "block_split"
	// EventClockJump is emitted when the wall clock jumps relative to the monotonic clock.
	EventClockJump = "clock_jump"
	// EventBufferEviction is emitted when the SQLite buffer evicts rows to honour its size cap.
	EventBufferEviction = "buffer_eviction"
	// EventConfigError is emitted when a tag or block is unreadable because of configuration.
	EventConfigError = "config_error"
)

// Event is a discrete occurrence. DeviceID is nil for service-level events.
type Event struct {
	ID       uuid.UUID
	Time     time.Time
	DeviceID *string
	Kind     string
	Detail   map[string]any
}

// NewEvent creates an Event with a UUIDv7 id and the current UTC time truncated
// to the millisecond. A nil detail becomes an empty map.
func NewEvent(kind string, dev *string, detail map[string]any) Event {
	if detail == nil {
		detail = map[string]any{}
	}
	return Event{
		ID:       uuid.Must(uuid.NewV7()),
		Time:     Now(),
		DeviceID: dev,
		Kind:     kind,
		Detail:   detail,
	}
}
