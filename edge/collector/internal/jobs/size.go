package jobs

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/metrics"
)

// DefaultSizeThreshold is the fraction of the size cap at which the size alarm fires (plan R2).
const DefaultSizeThreshold = 0.8

// SizeCheck reads the database size, publishes ems_mssql_data_bytes and raises the alarm
// (ems_mssql_size_alarm = 1 plus a WARN log) when the size reaches Threshold * MaxBytes.
type SizeCheck struct {
	// Source returns the data file bytes of the target database.
	Source func(ctx context.Context) (int64, error)
	// MaxBytes is the cap (max_db_size_gb); 0 disables the alarm but not the metric.
	MaxBytes  int64
	Threshold float64 // default DefaultSizeThreshold
	Log       *slog.Logger
}

// SizeReading is the result of a check.
type SizeReading struct {
	Bytes     int64
	MaxBytes  int64
	Fraction  float64 // Bytes / MaxBytes, 0 when MaxBytes is 0
	Alarm     bool
	Threshold float64
}

// Check runs one size check.
func (c SizeCheck) Check(ctx context.Context) (SizeReading, error) {
	th := c.Threshold
	if th <= 0 {
		th = DefaultSizeThreshold
	}
	b, err := c.Source(ctx)
	if err != nil {
		return SizeReading{}, fmt.Errorf("size check: %w", err)
	}
	r := SizeReading{Bytes: b, MaxBytes: c.MaxBytes, Threshold: th}
	metrics.MSSQLDataBytes.Set(float64(b))
	if c.MaxBytes > 0 {
		r.Fraction = float64(b) / float64(c.MaxBytes)
		// Compare in integers-as-floats exactly at the boundary: 80 % of the cap is an alarm.
		r.Alarm = float64(b) >= th*float64(c.MaxBytes)
	}
	if r.Alarm {
		metrics.MSSQLSizeAlarm.Set(1)
	} else {
		metrics.MSSQLSizeAlarm.Set(0)
	}
	log := c.Log
	if log == nil {
		log = slog.Default()
	}
	if r.Alarm {
		log.Warn("SIZE ALARM: target database is close to its size cap",
			"data_bytes", b, "max_bytes", c.MaxBytes, "percent", int(r.Fraction*1000)/10.0, "alarm_at_percent", th*100)
	} else {
		log.Info("size check", "data_bytes", b, "max_bytes", c.MaxBytes, "percent", int(r.Fraction*1000)/10.0)
	}
	return r, nil
}

// Job adapts the check to Job.Run (rows is 0).
func (c SizeCheck) Run(ctx context.Context) (int64, error) {
	_, err := c.Check(ctx)
	return 0, err
}
