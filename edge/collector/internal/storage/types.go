package storage

import (
	"errors"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/metrics"
)

// ErrInvalidBatch is wrapped by errors for rows the store refuses to persist
// (for example non-persistable quality). Retrying cannot succeed.
var ErrInvalidBatch = errors.New("store: invalid batch")

// ErrInvalidEventDetail is wrapped by errors for event details that cannot be
// serialised to JSON. Retrying cannot succeed.
var ErrInvalidEventDetail = errors.New("store: invalid event detail")

// Path is the value of the "path" label of ems_rows_written_total.
type Path string

// Write paths.
const (
	// PathLive is a normal flush of freshly produced rows.
	PathLive Path = metrics.PathLive
	// PathBackfill is a replay of rows buffered during a database outage.
	PathBackfill Path = metrics.PathBackfill
)

// WriteResult reports what one Write did.
type WriteResult struct {
	// Samples, Counters, Events and Aggregates are the rows actually inserted
	// (rows that already existed are not counted).
	Samples, Counters, Events, Aggregates int64
	// UnknownTags counts sample, counter and aggregate rows skipped because no tag row
	// exists for their (device_id, key).
	UnknownTags int
	// Held counts counter rows not stored because their counter is held until
	// the unit correction has run.
	Held int
	// UnknownEventDevices counts events skipped because their device_id has
	// no device row (events with a nil device are never skipped).
	UnknownEventDevices int
}

// Inserted returns the total number of rows inserted.
func (r WriteResult) Inserted() int64 { return r.Samples + r.Counters + r.Events + r.Aggregates }
