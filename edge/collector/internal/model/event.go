package model

import (
	"maps"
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
	// EventConfigChanged is emitted by store.Sync when the synced site/device/tag spec changes.
	EventConfigChanged = "config_changed"
	// EventLineDown is emitted once when every enabled meter behind one
	// connection (gateway or serial line) is offline. DeviceID is nil; the
	// detail carries the connection id and the device ids.
	EventLineDown = "line_down"
	// EventLineRestored is emitted once when a meter on a down line answers again.
	EventLineRestored = "line_restored"
	// EventPartialRead is emitted when some register blocks of a meter have
	// failed for more than 10 cycles in a row while others answer: a register
	// map or template problem, not communication. The detail lists the blocks.
	EventPartialRead = "partial_read"
	// EventPartialReadRestored is emitted when those blocks read again (or the
	// meter goes offline). With detail "start": true it only says that every
	// block of the meter has answered since the collector started.
	EventPartialReadRestored = "partial_read_restored"
	// EventWatchdogRestart is emitted when the stall watchdog restarts the collector.
	EventWatchdogRestart = "watchdog_restart"
)

// Event is a discrete occurrence. DeviceID is nil for service-level events.
//
// Detail values must be JSON-serializable (it is stored as JSON). Events read
// back from the buffer carry numbers as json.Number, so large integers such as
// counter values SHOULD be stored as decimal strings to stay lossless.
type Event struct {
	ID       uuid.UUID
	Time     time.Time
	DeviceID *string
	Kind     string
	Detail   map[string]any
}

// NewEvent creates an Event with a UUIDv7 id and the current UTC time truncated
// to the millisecond. A nil detail becomes an empty map; a non-nil detail is
// shallow-cloned, so later changes to the caller's map do not affect the event.
func NewEvent(kind string, dev *string, detail map[string]any) Event {
	if detail == nil {
		detail = map[string]any{}
	} else {
		detail = maps.Clone(detail)
	}
	return Event{
		ID:       uuid.Must(uuid.NewV7()),
		Time:     Now(),
		DeviceID: dev,
		Kind:     kind,
		Detail:   detail,
	}
}
