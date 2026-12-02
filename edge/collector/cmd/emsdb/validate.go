package main

import (
	"fmt"
	"io"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/config"
)

// cmdValidate loads the config and prints the plan. It returns the process
// exit code (0 valid, 1 invalid). Secret files that cannot be read are
// reported as warnings only: validate must work on a machine that does not
// hold the secrets (a CI runner, a developer PC).
func cmdValidate(path string, stdout, stderr io.Writer) int {
	cfg, err := config.Load(path)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "INVALID: %v\n", err)
		return 1
	}
	p := func(format string, a ...any) { _, _ = fmt.Fprintf(stdout, format, a...) }
	p("config OK: %s\n", cfg.Path)
	p("source %s\n", cfg.Source.String())
	p("target %s\n", cfg.Target.String())
	p("health http://%s (max_lag %s, reconcile_max_age %s); log %s\n",
		cfg.Health.Listen, cfg.Health.MaxLag, cfg.Health.ReconcileMaxAge, orNone(cfg.Logging.File))
	p("sync: every %s, batch %d rows, at most %d rows/cycle, overlap %s\n",
		cfg.Sync.Interval, cfg.Sync.BatchRows, cfg.Sync.MaxRowsPerCycle, cfg.Sync.Overlap)
	for _, n := range config.StreamNames {
		p("  stream %-16s %s\n", n, cfg.Sync.Streams[n])
	}
	if cfg.Reconcile.Enabled {
		p("reconcile: hourly %d d, daily %d d at %s, weekly %d d\n",
			cfg.Reconcile.HourlyDays, cfg.Reconcile.DailyDays, cfg.Reconcile.DailyAt, cfg.Reconcile.WeeklyDays)
	} else {
		p("reconcile: disabled\n")
	}
	p("jobs: retention at %s, reorganize on %s, size check every %s\n",
		cfg.Jobs.RetentionAt, cfg.Jobs.ReorganizeWeekday, cfg.Jobs.SizeCheckInterval)

	if _, err := cfg.Source.Password(); err != nil {
		p("warning: %v\n", err)
	}
	if _, err := cfg.Target.Password(); err != nil {
		p("warning: %v\n", err)
	}
	return 0
}

func orNone(s string) string {
	if s == "" {
		return "(none)"
	}
	return s
}
