package metrics

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestRegistryGathersAllMetrics(t *testing.T) {
	PollDuration.WithLabelValues("c", "d", "b").Observe(0.02)
	PollErrors.WithLabelValues("d", "timeout").Inc()
	PollOverrun.WithLabelValues("c").Inc()
	BlockSplit.WithLabelValues("d", "b").Inc()
	LastGoodRead.WithLabelValues("d").Set(1)
	DeviceOnline.WithLabelValues("d").Set(1)
	BufferRows.WithLabelValues("sample").Set(1)
	BufferBytes.Set(1)
	BufferDroppedRows.WithLabelValues("sample").Inc()
	DBUp.Set(1)
	DBWriteErrors.Inc()
	RowsEnqueued.WithLabelValues("sample").Inc()
	RowsWritten.WithLabelValues("sample", "live").Inc()
	AggRows.WithLabelValues("d").Inc()
	AggLateReads.WithLabelValues("d").Inc()

	mfs, err := Registry().Gather()
	require.NoError(t, err)
	got := map[string]bool{}
	for _, mf := range mfs {
		got[mf.GetName()] = true
	}
	for _, n := range []string{
		"ems_poll_duration_seconds", "ems_poll_errors_total", "ems_poll_overrun_total", "ems_block_split_total",
		"ems_last_good_read_timestamp_seconds", "ems_device_online",
		"ems_buffer_rows", "ems_buffer_bytes", "ems_buffer_dropped_rows_total",
		"ems_db_up", "ems_db_write_errors_total", "ems_rows_enqueued_total", "ems_rows_written_total",
		"ems_agg_rows_total", "ems_agg_late_reads_total",
		"go_memstats_alloc_bytes",
	} {
		require.True(t, got[n], "missing metric %s", n)
	}
	// process collector is platform-dependent but available on windows and linux
	require.True(t, got["process_resident_memory_bytes"], "missing process_resident_memory_bytes")
}

func TestLabelConstants(t *testing.T) {
	require.Equal(t, "timeout", ErrTypeTimeout)
	require.Equal(t, "exception", ErrTypeException)
	require.Equal(t, "conn", ErrTypeConn)
	require.Equal(t, "crc", ErrTypeCRC)
	require.Equal(t, "sample", TableSample)
	require.Equal(t, "counter_reading", TableCounter)
	require.Equal(t, "event", TableEvent)
	require.Equal(t, "sample_1m", TableAggregate)
	require.Equal(t, "live", PathLive)
	require.Equal(t, "backfill", PathBackfill)
}
