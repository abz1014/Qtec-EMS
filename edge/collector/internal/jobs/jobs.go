package jobs

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/metrics"
)

// Job is one scheduled task. Run returns the number of rows it processed.
type Job struct {
	Name     string
	Schedule Schedule
	// RunOnStart runs the job once when the scheduler starts, before its first scheduled time.
	RunOnStart bool
	Run        func(ctx context.Context) (rows int64, err error)
}

// Locker keeps two runners (processes or hosts) from running the same job at once.
type Locker interface {
	// TryLock returns immediately. acquired is false when another runner holds the lock.
	// release must be called exactly once when acquired.
	TryLock(ctx context.Context, name string) (release func(), acquired bool, err error)
}

// Recorder logs runs (ops.job_run on SQL Server).
type Recorder interface {
	// Start is called with the job lock held.
	Start(ctx context.Context, job string) (runID int64, err error)
	Finish(ctx context.Context, runID int64, ok bool, rows int64, errText string) error
}

// Clock abstracts time for tests.
type Clock interface {
	Now() time.Time
	// After waits for d (like time.After).
	After(d time.Duration) <-chan time.Time
}

type realClock struct{}

func (realClock) Now() time.Time                         { return time.Now() }
func (realClock) After(d time.Duration) <-chan time.Time { return time.After(d) }

// Status is the outcome of one attempt to run a job.
type Status string

const (
	StatusOK      Status = "ok"
	StatusFailed  Status = "failed"
	StatusSkipped Status = "skipped" // another runner holds the lock
)

// Result describes one attempt.
type Result struct {
	Job      string
	Status   Status
	RunID    int64
	Rows     int64
	Err      error
	Started  time.Time
	Finished time.Time
}

// Options configures a Scheduler.
type Options struct {
	Jobs     []Job
	Locker   Locker
	Recorder Recorder
	Clock    Clock             // default: the system clock
	Log      *slog.Logger      // default: slog.Default()
	Scrub    func(error) error // optional: removes secrets from error text before it is logged or recorded
	// FinishTimeout bounds the bookkeeping after a run (also used after shutdown). Default 15 s.
	FinishTimeout time.Duration
}

// Scheduler runs jobs on their schedules, one at a time, each guarded by Locker and logged by Recorder.
type Scheduler struct {
	jobs []Job
	opt  Options
}

// New validates the options.
func New(opt Options) (*Scheduler, error) {
	if opt.Locker == nil || opt.Recorder == nil {
		return nil, errors.New("jobs: Locker and Recorder are required")
	}
	seen := map[string]bool{}
	for _, j := range opt.Jobs {
		if j.Name == "" || j.Run == nil || j.Schedule == nil {
			return nil, fmt.Errorf("jobs: job %q needs a name, a schedule and a Run func", j.Name)
		}
		if seen[j.Name] {
			return nil, fmt.Errorf("jobs: duplicate job %q", j.Name)
		}
		seen[j.Name] = true
	}
	if opt.Clock == nil {
		opt.Clock = realClock{}
	}
	if opt.Log == nil {
		opt.Log = slog.Default()
	}
	if opt.Scrub == nil {
		opt.Scrub = func(err error) error { return err }
	}
	if opt.FinishTimeout <= 0 {
		opt.FinishTimeout = 15 * time.Second
	}
	return &Scheduler{jobs: append([]Job(nil), opt.Jobs...), opt: opt}, nil
}

// Jobs returns the registered jobs in registration order.
func (s *Scheduler) Jobs() []Job { return append([]Job(nil), s.jobs...) }

// Names returns the sorted job names.
func (s *Scheduler) Names() []string {
	n := make([]string, 0, len(s.jobs))
	for _, j := range s.jobs {
		n = append(n, j.Name)
	}
	sort.Strings(n)
	return n
}

// RunNow runs the named job immediately (outside its schedule), with the same lock and logging.
func (s *Scheduler) RunNow(ctx context.Context, name string) (Result, error) {
	for _, j := range s.jobs {
		if j.Name == name {
			return s.run(ctx, j), nil
		}
	}
	return Result{}, fmt.Errorf("jobs: unknown job %q", name)
}

// Run schedules the jobs until ctx ends. A job that is overdue after a long run starts as soon as the
// previous job finishes; a run missed while emsdb was down is not made up (the next slot is used).
func (s *Scheduler) Run(ctx context.Context) error {
	if len(s.jobs) == 0 {
		<-ctx.Done()
		return nil
	}
	clk := s.opt.Clock
	next := make([]time.Time, len(s.jobs))
	start := clk.Now()
	for i, j := range s.jobs {
		if j.RunOnStart {
			next[i] = start
		} else {
			next[i] = j.Schedule.Next(start)
		}
	}
	for ctx.Err() == nil {
		earliest := next[0]
		for _, t := range next[1:] {
			if t.Before(earliest) {
				earliest = t
			}
		}
		if wait := earliest.Sub(clk.Now()); wait > 0 {
			select {
			case <-ctx.Done():
				return nil
			case <-clk.After(wait):
			}
		}
		now := clk.Now()
		for i, j := range s.jobs {
			if ctx.Err() != nil {
				return nil
			}
			if next[i].After(now) {
				continue
			}
			s.run(ctx, j)
			next[i] = j.Schedule.Next(clk.Now())
		}
	}
	return nil
}

func (s *Scheduler) run(ctx context.Context, j Job) Result {
	log := s.opt.Log.With("job", j.Name)
	res := Result{Job: j.Name, Started: s.opt.Clock.Now()}
	fail := func(err error) Result {
		res.Status, res.Err, res.Finished = StatusFailed, s.opt.Scrub(err), s.opt.Clock.Now()
		metrics.JobFailures.WithLabelValues(j.Name).Inc()
		metrics.JobLastRun.WithLabelValues(j.Name).Set(float64(res.Finished.Unix()))
		log.Error("job failed", "err", res.Err)
		return res
	}

	release, ok, err := s.opt.Locker.TryLock(ctx, j.Name)
	if err != nil {
		return fail(fmt.Errorf("lock: %w", err))
	}
	if !ok {
		res.Status, res.Finished = StatusSkipped, s.opt.Clock.Now()
		log.Info("job skipped: another runner holds the lock")
		return res
	}
	defer release()

	id, err := s.opt.Recorder.Start(ctx, j.Name)
	if err != nil {
		return fail(fmt.Errorf("record start: %w", err))
	}
	res.RunID = id
	log.Info("job started", "run_id", id)

	rows, runErr := s.safeRun(ctx, j)
	res.Rows = rows
	res.Finished = s.opt.Clock.Now()
	errText := ""
	if runErr != nil {
		runErr = s.opt.Scrub(runErr)
		errText = runErr.Error()
	}
	// The bookkeeping must survive a cancelled ctx (shutdown during a run).
	fctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), s.opt.FinishTimeout)
	defer cancel()
	if err := s.opt.Recorder.Finish(fctx, id, runErr == nil, rows, errText); err != nil {
		log.Error("job record finish failed", "run_id", id, "err", s.opt.Scrub(err))
	}
	metrics.JobLastRun.WithLabelValues(j.Name).Set(float64(res.Finished.Unix()))
	if runErr != nil {
		res.Status, res.Err = StatusFailed, runErr
		metrics.JobFailures.WithLabelValues(j.Name).Inc()
		log.Error("job failed", "run_id", id, "rows", rows, "err", runErr)
		return res
	}
	res.Status = StatusOK
	log.Info("job finished", "run_id", id, "rows", rows, "took", res.Finished.Sub(res.Started).String())
	return res
}

func (s *Scheduler) safeRun(ctx context.Context, j Job) (rows int64, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("panic: %v", r)
		}
	}()
	return j.Run(ctx)
}
