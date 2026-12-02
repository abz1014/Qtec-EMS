package main

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"log/slog"
	"os"
	"strings"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/connect"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/redact"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/jobs"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/jobs/mssqljobs"
)

// Job names (also the ops.job_run.job values and the metric label).
const (
	jobRetention        = "retention"
	jobIndexMaintenance = "index_maintenance"
	jobSizeCheck        = "size_check"
)

// reorganizeAt is the time of day (Asia/Karachi) of the weekly index maintenance; retention runs
// earlier (jobs.retention_at), and the scheduler runs jobs one at a time anyway.
const reorganizeAt = "04:30"

// newScheduler builds the maintenance scheduler of the target database (plan section 6, "Scheduling").
func newScheduler(cfg *config.Config, db *sql.DB, log *slog.Logger, scrub func(error) error) (*jobs.Scheduler, error) {
	loc := jobs.Karachi()
	retention, err := jobs.Daily(cfg.Jobs.RetentionAt, loc)
	if err != nil {
		return nil, fmt.Errorf("jobs.retention_at: %w", err)
	}
	reorg, err := jobs.Weekly(cfg.Jobs.ReorganizeWeekday, reorganizeAt, loc)
	if err != nil {
		return nil, fmt.Errorf("jobs.reorganize_weekday: %w", err)
	}
	size, err := jobs.Every(cfg.Jobs.SizeCheckInterval)
	if err != nil {
		return nil, fmt.Errorf("jobs.size_check_interval: %w", err)
	}
	check := jobs.SizeCheck{
		Source:   mssqljobs.DataBytes(db),
		MaxBytes: int64(cfg.Target.MaxDBSizeGB) << 30,
		Log:      log.With("job", jobSizeCheck),
	}
	return jobs.New(jobs.Options{
		Jobs: []jobs.Job{
			{Name: jobRetention, Schedule: retention, Run: mssqljobs.Retention(log.With("job", jobRetention), db)},
			{Name: jobIndexMaintenance, Schedule: reorg, Run: mssqljobs.IndexMaintenance(log.With("job", jobIndexMaintenance), db)},
			{Name: jobSizeCheck, Schedule: size, RunOnStart: true, Run: check.Run},
		},
		Locker:   mssqljobs.Locker{DB: db},
		Recorder: mssqljobs.Recorder{DB: db},
		Log:      log,
		Scrub:    scrub,
	})
}

const jobsUsage = "usage: emsdb jobs [-config path] [list | run <name|all>]\n"

// cmdJobs implements "emsdb jobs": list the jobs with their last run, or run jobs once now (guarded by
// the same application lock as the scheduler, so it never overlaps a running emsdb).
func cmdJobs(opts options, stdout, stderr io.Writer) int {
	action, names := "list", []string(nil)
	if len(opts.args) > 0 {
		action, names = opts.args[0], opts.args[1:]
	}
	if action != "list" && (action != "run" || len(names) == 0) || action == "list" && len(names) > 0 {
		_, _ = io.WriteString(stderr, jobsUsage)
		return 2
	}
	cfg, err := config.Load(opts.configPath)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "emsdb jobs: %v\n", err)
		return 1
	}
	secrets := &redact.Set{}
	pw, err := cfg.Target.Password()
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "emsdb jobs: %v\n", err)
		return 1
	}
	secrets.Add(pw)
	dst, err := connect.OpenMSSQL(cfg.Target, pw)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "emsdb jobs: %v\n", secrets.Err(err))
		return 1
	}
	defer func() { _ = dst.Close() }()

	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{ReplaceAttr: secrets.ReplaceAttr}))
	sched, err := newScheduler(cfg, dst.DB(), logger, secrets.Err)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "emsdb jobs: %v\n", err)
		return 1
	}
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Hour)
	defer cancel()
	if action == "list" {
		return listJobs(ctx, sched, dst.DB(), stdout)
	}
	return runJobs(ctx, sched, names, stdout, stderr)
}

func listJobs(ctx context.Context, sched *jobs.Scheduler, db *sql.DB, stdout io.Writer) int {
	lctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	last, err := mssqljobs.LastRuns(lctx, db)
	if err != nil {
		_, _ = fmt.Fprintf(stdout, "(last runs unavailable: %v)\n", err)
	}
	now := time.Now()
	for _, j := range sched.Jobs() {
		line := fmt.Sprintf("%-18s %-34s next %s", j.Name, j.Schedule, j.Schedule.Next(now).In(jobs.Karachi()).Format("2006-01-02 15:04 MST"))
		if r, ok := last[j.Name]; ok {
			state := "running"
			if r.OK.Valid {
				state = map[bool]string{true: "ok", false: "FAILED"}[r.OK.Bool]
			}
			line += fmt.Sprintf("  last %s %s rows=%d", r.StartedAt.UTC().Format("2006-01-02 15:04Z"), state, r.Rows.Int64)
			if r.Error.Valid && r.Error.String != "" {
				line += " error=" + oneLine(r.Error.String)
			}
		} else if err == nil {
			line += "  last: never"
		}
		_, _ = fmt.Fprintln(stdout, line)
	}
	return 0
}

func oneLine(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if len(s) > 120 {
		s = s[:120] + "..."
	}
	return s
}

func runJobs(ctx context.Context, sched *jobs.Scheduler, names []string, stdout, stderr io.Writer) int {
	if len(names) == 1 && names[0] == "all" {
		names = sched.Names()
	}
	code := 0
	for _, n := range names {
		res, err := sched.RunNow(ctx, n)
		switch {
		case err != nil:
			_, _ = fmt.Fprintf(stderr, "emsdb jobs: %v\n", err)
			code = 2
		case res.Status == jobs.StatusOK:
			_, _ = fmt.Fprintf(stdout, "%s: ok, rows=%d, run_id=%d\n", n, res.Rows, res.RunID)
		case res.Status == jobs.StatusSkipped:
			_, _ = fmt.Fprintf(stdout, "%s: skipped, another runner holds the lock\n", n)
		default:
			_, _ = fmt.Fprintf(stdout, "%s: FAILED: %v\n", n, res.Err)
			if code == 0 {
				code = 1
			}
		}
	}
	return code
}
