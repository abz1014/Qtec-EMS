package jobs

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func pk(t *testing.T) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation(KarachiZone)
	require.NoError(t, err)
	return loc
}

func TestDailyScheduleKarachi(t *testing.T) {
	loc := pk(t)
	s, err := Daily("03:30", loc)
	require.NoError(t, err)
	// 02:00 Karachi (= 21:00 UTC the day before) -> 03:30 the same Karachi day.
	got := s.Next(time.Date(2026, 3, 1, 21, 0, 0, 0, time.UTC))
	require.Equal(t, time.Date(2026, 3, 1, 22, 30, 0, 0, time.UTC), got.UTC())
	require.Equal(t, 5*3600, offset(got))
	// Exactly at the due time -> the next day.
	got = s.Next(time.Date(2026, 3, 1, 22, 30, 0, 0, time.UTC))
	require.Equal(t, time.Date(2026, 3, 2, 22, 30, 0, 0, time.UTC), got.UTC())
	// 04:00 Karachi -> tomorrow 03:30 Karachi.
	got = s.Next(time.Date(2026, 3, 1, 23, 0, 0, 0, time.UTC))
	require.Equal(t, time.Date(2026, 3, 2, 22, 30, 0, 0, time.UTC), got.UTC())
	// The Karachi day, not the UTC day, decides: 22:00 UTC Dec 31 is already Jan 1 in Karachi.
	got = s.Next(time.Date(2026, 12, 31, 22, 0, 0, 0, time.UTC))
	require.Equal(t, time.Date(2027, 1, 1, 3, 30, 0, 0, loc), got)
	require.Contains(t, s.String(), "daily at 03:30")
}

func offset(t time.Time) int { _, o := t.Zone(); return o }

func TestWeeklySchedule(t *testing.T) {
	loc := pk(t)
	s, err := Weekly("Sunday", "04:30", loc)
	require.NoError(t, err)
	// 2026-03-01 is a Sunday.
	require.Equal(t, time.Sunday, time.Date(2026, 3, 1, 0, 0, 0, 0, loc).Weekday())
	// Sunday 04:00 Karachi -> same day 04:30.
	require.Equal(t, time.Date(2026, 3, 1, 4, 30, 0, 0, loc), s.Next(time.Date(2026, 3, 1, 4, 0, 0, 0, loc)))
	// Sunday 04:30 exactly and Sunday 05:00 -> next Sunday.
	require.Equal(t, time.Date(2026, 3, 8, 4, 30, 0, 0, loc), s.Next(time.Date(2026, 3, 1, 4, 30, 0, 0, loc)))
	require.Equal(t, time.Date(2026, 3, 8, 4, 30, 0, 0, loc), s.Next(time.Date(2026, 3, 1, 5, 0, 0, 0, loc)))
	// Wednesday -> following Sunday; month rollover.
	require.Equal(t, time.Date(2026, 3, 8, 4, 30, 0, 0, loc), s.Next(time.Date(2026, 3, 4, 12, 0, 0, 0, loc)))
	require.Equal(t, time.Date(2026, 4, 5, 4, 30, 0, 0, loc), s.Next(time.Date(2026, 3, 31, 12, 0, 0, 0, loc)))
	require.Contains(t, s.String(), "weekly on Sunday")
}

func TestIntervalSchedule(t *testing.T) {
	s, err := Every(time.Hour)
	require.NoError(t, err)
	at := time.Date(2026, 3, 1, 10, 15, 0, 0, time.UTC)
	require.Equal(t, at.Add(time.Hour), s.Next(at))
	_, err = Every(0)
	require.Error(t, err)
}

func TestScheduleParsing(t *testing.T) {
	for _, bad := range []string{"", "3:30", "24:00", "03:60", "0330", "aa:bb", "03:30:00"} {
		_, err := Daily(bad, time.UTC)
		require.Error(t, err, bad)
	}
	_, err := Weekly("funday", "03:30", time.UTC)
	require.Error(t, err)
	d, err := ParseWeekday("SUNDAY")
	require.NoError(t, err)
	require.Equal(t, time.Sunday, d)
}

func TestKarachiIsUTCPlus5(t *testing.T) {
	require.Equal(t, 5*3600, offset(time.Date(2026, 7, 1, 12, 0, 0, 0, Karachi())))
}

func newSched(t *testing.T, clk Clock, lk Locker, rec Recorder, jobs ...Job) *Scheduler {
	t.Helper()
	s, err := New(Options{Jobs: jobs, Locker: lk, Recorder: rec, Clock: clk})
	require.NoError(t, err)
	return s
}

func TestSchedulerRunsOnFakeClock(t *testing.T) {
	loc := pk(t)
	clk := newFakeClock(time.Date(2026, 3, 1, 3, 0, 0, 0, loc)) // 03:00 Karachi
	daily, _ := Daily("03:30", loc)
	hourly, _ := Every(time.Hour)
	runs := make(chan string, 20)
	mk := func(name string, rows int64, s Schedule) Job {
		return Job{Name: name, Schedule: s, Run: func(context.Context) (int64, error) { runs <- name; return rows, nil }}
	}
	rec := &memRecorder{}
	s := newSched(t, clk, newMemLocker(), rec, mk("t_sched_daily", 7, daily), mk("t_sched_hourly", 3, hourly))

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); _ = s.Run(ctx) }()
	expect := func(want string) {
		t.Helper()
		select {
		case got := <-runs:
			require.Equal(t, want, got)
		case <-time.After(5 * time.Second):
			t.Fatalf("timeout waiting for %s", want)
		}
	}
	noRun := func() {
		t.Helper()
		select {
		case got := <-runs:
			t.Fatalf("unexpected run of %s", got)
		case <-time.After(30 * time.Millisecond):
		}
	}

	clk.BlockUntilWaiters(t, 1)
	noRun()
	clk.Advance(30 * time.Minute) // 03:30: daily is due
	expect("t_sched_daily")
	clk.BlockUntilWaiters(t, 1)
	clk.Advance(30 * time.Minute) // 04:00: hourly (due at 04:00)
	expect("t_sched_hourly")
	clk.BlockUntilWaiters(t, 1)
	noRun()
	clk.Advance(24 * time.Hour) // both due, in registration order
	expect("t_sched_daily")
	expect("t_sched_hourly")

	cancel()
	<-done
	got := rec.snapshot()
	require.Len(t, got, 4)
	require.Equal(t, recRow{Job: "t_sched_daily", Finished: true, OK: true, Rows: 7}, got[0])
	require.Equal(t, recRow{Job: "t_sched_hourly", Finished: true, OK: true, Rows: 3}, got[1])
	require.Equal(t, float64(time.Date(2026, 3, 2, 4, 0, 0, 0, loc).Unix()), metricValue(t, "ems_job_last_run_timestamp", "job", "t_sched_hourly"))
}

func TestRunOnStart(t *testing.T) {
	clk := newFakeClock(time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC))
	hourly, _ := Every(time.Hour)
	runs := make(chan struct{}, 2)
	s := newSched(t, clk, newMemLocker(), &memRecorder{},
		Job{Name: "t_onstart", Schedule: hourly, RunOnStart: true, Run: func(context.Context) (int64, error) { runs <- struct{}{}; return 0, nil }})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); _ = s.Run(ctx) }()
	select {
	case <-runs:
	case <-time.After(5 * time.Second):
		t.Fatal("RunOnStart job did not run")
	}
	clk.BlockUntilWaiters(t, 1)
	cancel()
	<-done
}

func TestFailureRecordedAndCounted(t *testing.T) {
	rec := &memRecorder{}
	hourly, _ := Every(time.Hour)
	s, err := New(Options{
		Locker: newMemLocker(), Recorder: rec, Clock: newFakeClock(time.Unix(1_800_000_000, 0)),
		Scrub: func(err error) error { return errors.New(strings.ReplaceAll(err.Error(), "s3cret", "***")) },
		Jobs: []Job{
			{Name: "t_fail", Schedule: hourly, Run: func(context.Context) (int64, error) { return 5, errors.New("boom s3cret") }},
			{Name: "t_panic", Schedule: hourly, Run: func(context.Context) (int64, error) { panic("kaput") }},
		},
	})
	require.NoError(t, err)
	before := metricValue(t, "ems_job_failures_total", "job", "t_fail")

	res, err := s.RunNow(context.Background(), "t_fail")
	require.NoError(t, err)
	require.Equal(t, StatusFailed, res.Status)
	require.EqualError(t, res.Err, "boom ***")
	require.Equal(t, before+1, metricValue(t, "ems_job_failures_total", "job", "t_fail"))
	require.Equal(t, float64(1_800_000_000), metricValue(t, "ems_job_last_run_timestamp", "job", "t_fail"))

	res, _ = s.RunNow(context.Background(), "t_panic")
	require.Equal(t, StatusFailed, res.Status)
	require.Contains(t, res.Err.Error(), "panic: kaput")

	got := rec.snapshot()
	require.Equal(t, recRow{Job: "t_fail", Finished: true, OK: false, Rows: 5, Err: "boom ***"}, got[0])
	require.False(t, got[1].OK)

	_, err = s.RunNow(context.Background(), "nope")
	require.Error(t, err)
}

func TestLockBusySkips(t *testing.T) {
	lk := newMemLocker()
	rec := &memRecorder{}
	hourly, _ := Every(time.Hour)
	started, release := make(chan struct{}), make(chan struct{})
	s := newSched(t, newFakeClock(time.Unix(1_800_000_000, 0)), lk, rec,
		Job{Name: "t_overlap", Schedule: hourly, Run: func(context.Context) (int64, error) {
			close(started)
			<-release
			return 1, nil
		}})
	// A second scheduler sharing the lock stands for a second runner (another process).
	other := newSched(t, newFakeClock(time.Unix(1_800_000_000, 0)), lk, rec,
		Job{Name: "t_overlap", Schedule: hourly, Run: func(context.Context) (int64, error) {
			t.Error("the second runner must not run the job")
			return 0, nil
		}})

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		res, _ := s.RunNow(context.Background(), "t_overlap")
		require.Equal(t, StatusOK, res.Status)
	}()
	<-started
	res, err := other.RunNow(context.Background(), "t_overlap")
	require.NoError(t, err)
	require.Equal(t, StatusSkipped, res.Status)
	require.Zero(t, res.RunID)
	close(release)
	wg.Wait()
	require.Len(t, rec.snapshot(), 1, "the skipped attempt must not create a job_run row")

}

func TestLockErrorIsFailure(t *testing.T) {
	lk := newMemLocker()
	lk.err = errors.New("db down")
	hourly, _ := Every(time.Hour)
	s := newSched(t, newFakeClock(time.Unix(1_800_000_000, 0)), lk, &memRecorder{},
		Job{Name: "t_lockerr", Schedule: hourly, Run: func(context.Context) (int64, error) { return 0, nil }})
	res, _ := s.RunNow(context.Background(), "t_lockerr")
	require.Equal(t, StatusFailed, res.Status)
	require.ErrorContains(t, res.Err, "db down")
	require.Equal(t, float64(1), metricValue(t, "ems_job_failures_total", "job", "t_lockerr"))
}

func TestNewValidation(t *testing.T) {
	hourly, _ := Every(time.Hour)
	ok := func(context.Context) (int64, error) { return 0, nil }
	_, err := New(Options{Recorder: &memRecorder{}})
	require.Error(t, err)
	_, err = New(Options{Locker: newMemLocker(), Recorder: &memRecorder{}, Jobs: []Job{{Name: "a", Schedule: hourly, Run: ok}, {Name: "a", Schedule: hourly, Run: ok}}})
	require.ErrorContains(t, err, "duplicate")
	_, err = New(Options{Locker: newMemLocker(), Recorder: &memRecorder{}, Jobs: []Job{{Name: "", Schedule: hourly, Run: ok}}})
	require.Error(t, err)
}
