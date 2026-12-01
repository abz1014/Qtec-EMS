// Package metrics defines every Prometheus collector used by the collector
// service on a dedicated registry, so no package conflicts with another.
package metrics

import (
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
)

var registry = prometheus.NewRegistry()

// Registry returns the custom registry holding all ems_* metrics plus the Go and process collectors.
func Registry() *prometheus.Registry { return registry }

// PollBuckets are histogram buckets (seconds) suited to 5 ms to 5 s poll durations.
var PollBuckets = []float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5}

// Polling metrics.
var (
	// PollDuration is the duration of one block read.
	PollDuration = prometheus.NewHistogramVec(prometheus.HistogramOpts{
		Name: "ems_poll_duration_seconds", Help: "Duration of a block read.", Buckets: PollBuckets,
	}, []string{"connection", "device", "block"})
	// PollErrors counts failed reads by type (timeout, exception, conn, crc).
	PollErrors = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "ems_poll_errors_total", Help: "Poll errors by type (timeout|exception|conn|crc).",
	}, []string{"device", "type"})
	// PollOverrun counts scheduler ticks that were late and skipped ahead.
	PollOverrun = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "ems_poll_overrun_total", Help: "Late scheduler ticks skipped, per connection.",
	}, []string{"connection"})
	// BlockSplit counts block splits after illegal-address exceptions.
	BlockSplit = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "ems_block_split_total", Help: "Block splits after exception 02.",
	}, []string{"device", "block"})
)

// Device status metrics.
var (
	// LastGoodRead is the Unix time of the last successful read of a device.
	LastGoodRead = prometheus.NewGaugeVec(prometheus.GaugeOpts{
		Name: "ems_last_good_read_timestamp_seconds", Help: "Unix time of the last good read.",
	}, []string{"device"})
	// DeviceOnline is 1 when a device is online, 0 when offline.
	DeviceOnline = prometheus.NewGaugeVec(prometheus.GaugeOpts{
		Name: "ems_device_online", Help: "1 if the device is online, 0 if offline.",
	}, []string{"device"})
)

// Buffer metrics.
var (
	// BufferRows is the number of rows in the SQLite buffer by kind.
	BufferRows = prometheus.NewGaugeVec(prometheus.GaugeOpts{
		Name: "ems_buffer_rows", Help: "Rows in the SQLite buffer by kind.",
	}, []string{"kind"})
	// BufferBytes is the used size of the SQLite buffer in bytes.
	BufferBytes = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "ems_buffer_bytes", Help: "Used bytes of the SQLite buffer.",
	})
	// BufferDroppedRows counts rows evicted from the buffer by kind.
	BufferDroppedRows = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "ems_buffer_dropped_rows_total", Help: "Rows evicted from the buffer by kind.",
	}, []string{"kind"})
)

// Database metrics.
var (
	// DBUp is 1 when the database is reachable.
	DBUp = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "ems_db_up", Help: "1 if the database is reachable.",
	})
	// DBWriteErrors counts failed database writes.
	DBWriteErrors = prometheus.NewCounter(prometheus.CounterOpts{
		Name: "ems_db_write_errors_total", Help: "Failed database writes.",
	})
	// RowsEnqueued counts rows handed to the sink by table.
	RowsEnqueued = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "ems_rows_enqueued_total", Help: "Rows enqueued to the sink by table.",
	}, []string{"table"})
	// RowsWritten counts rows written to the database by table and path (live|backfill).
	RowsWritten = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "ems_rows_written_total", Help: "Rows written to the database by table and path (live|backfill).",
	}, []string{"table", "path"})
)

// Aggregation metrics.
var (
	// AggRows counts 1-minute aggregate rows produced.
	AggRows = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "ems_agg_rows_total", Help: "1-minute aggregate rows produced.",
	}, []string{"device"})
	// AggLateReads counts reads that arrived after their minute bucket was closed.
	AggLateReads = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "ems_agg_late_reads_total", Help: "Reads that arrived after their minute bucket was closed.",
	}, []string{"device"})
)

func init() {
	registry.MustRegister(
		collectors.NewGoCollector(),
		collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}),
		PollDuration, PollErrors, PollOverrun, BlockSplit,
		LastGoodRead, DeviceOnline,
		BufferRows, BufferBytes, BufferDroppedRows,
		DBUp, DBWriteErrors, RowsEnqueued, RowsWritten,
		AggRows, AggLateReads,
	)
}
