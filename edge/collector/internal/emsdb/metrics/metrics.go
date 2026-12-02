// Package metrics defines the Prometheus metrics of emsdb on a dedicated
// registry (served on /metrics, loopback only).
package metrics

import (
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
)

var registry = prometheus.NewRegistry()

// Registry returns the registry holding all ems_* metrics plus Go/process collectors.
func Registry() *prometheus.Registry { return registry }

// Error kinds for SyncErrors.
const (
	KindSource = "source"
	KindTarget = "target"
	KindData   = "data"
)

// Row operations for SyncRows.
const (
	OpInsert  = "insert"
	OpDelete  = "delete"
	OpReplace = "replace"
)

// Sync metrics.
var (
	SyncLag = prometheus.NewGaugeVec(prometheus.GaugeOpts{
		Name: "ems_sync_lag_seconds", Help: "Seconds between source now() and the stream watermark.",
	}, []string{"stream"})
	SyncRows = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "ems_sync_rows_total", Help: "Rows written to the target by stream and operation (insert|delete|replace).",
	}, []string{"stream", "op"})
	SyncErrors = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "ems_sync_errors_total", Help: "Sync errors by stream and kind (source|target|data).",
	}, []string{"stream", "kind"})
	ReconcileMismatch = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "ems_sync_reconcile_mismatch_total", Help: "Reconcile mismatches found, by table.",
	}, []string{"table"})
	SyncLastSuccess = prometheus.NewGaugeVec(prometheus.GaugeOpts{
		Name: "ems_sync_last_success_timestamp", Help: "Unix time of the last successful cycle of a stream.",
	}, []string{"stream"})
	SourceUp = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "ems_sync_source_up", Help: "1 if the source database answered the last check.",
	})
	TargetUp = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "ems_sync_target_up", Help: "1 if the target database answered the last check.",
	})
	MSSQLDataBytes = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "ems_mssql_data_bytes", Help: "Size of the target database data files in bytes.",
	})
	JobLastRun = prometheus.NewGaugeVec(prometheus.GaugeOpts{
		Name: "ems_job_last_run_timestamp", Help: "Unix time of the last run of a job.",
	}, []string{"job"})
	JobFailures = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "ems_job_failures_total", Help: "Failed job runs.",
	}, []string{"job"})
	MSSQLSizeAlarm = prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "ems_mssql_size_alarm", Help: "1 while the target database size is at or above 80 percent of target.max_db_size_gb.",
	})
	BuildInfo = prometheus.NewGaugeVec(prometheus.GaugeOpts{
		Name: "ems_emsdb_build_info", Help: "emsdb build information (value is always 1).",
	}, []string{"version"})
)

func init() {
	registry.MustRegister(
		SyncLag, SyncRows, SyncErrors, ReconcileMismatch, SyncLastSuccess,
		SourceUp, TargetUp, MSSQLDataBytes, MSSQLSizeAlarm, JobLastRun, JobFailures, BuildInfo,
		collectors.NewGoCollector(),
		collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}),
	)
}
