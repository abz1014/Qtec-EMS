package metrics

// Label values for ems_poll_errors_total{type}.
const (
	// ErrTypeTimeout is a request that got no response in time.
	ErrTypeTimeout = "timeout"
	// ErrTypeException is a Modbus exception response.
	ErrTypeException = "exception"
	// ErrTypeConn is a connection-level failure.
	ErrTypeConn = "conn"
	// ErrTypeCRC is a frame CRC error (reserved for RTU).
	ErrTypeCRC = "crc"
)

// Table label values. They equal the database table names and are used both
// for the "table" label and for the buffer "kind" label.
const (
	// TableSample is the sample table.
	TableSample = "sample"
	// TableCounter is the counter_reading table.
	TableCounter = "counter_reading"
	// TableEvent is the event table.
	TableEvent = "event"
	// TableAggregate is the sample_1m (1-minute aggregate) table.
	TableAggregate = "sample_1m"
)

// Label values for ems_rows_written_total{path}.
const (
	// PathLive is a normal flush of freshly produced rows.
	PathLive = "live"
	// PathBackfill is a replay of rows buffered during a database outage.
	PathBackfill = "backfill"
)
