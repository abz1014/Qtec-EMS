package jobs

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/metrics"
)

// fakeClock is a manual clock: time only moves with Advance.
type fakeClock struct {
	mu      sync.Mutex
	now     time.Time
	waiters []fakeWaiter
}

type fakeWaiter struct {
	at time.Time
	ch chan time.Time
}

func newFakeClock(now time.Time) *fakeClock { return &fakeClock{now: now} }

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) After(d time.Duration) <-chan time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	ch := make(chan time.Time, 1)
	c.waiters = append(c.waiters, fakeWaiter{c.now.Add(d), ch})
	return ch
}

// Advance moves the clock and fires every waiter that became due.
func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
	var keep []fakeWaiter
	for _, w := range c.waiters {
		if !w.at.After(c.now) {
			w.ch <- c.now
		} else {
			keep = append(keep, w)
		}
	}
	c.waiters = keep
}

// BlockUntilWaiters waits until the scheduler is sleeping on the clock.
func (c *fakeClock) BlockUntilWaiters(t *testing.T, n int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		c.mu.Lock()
		got := len(c.waiters)
		c.mu.Unlock()
		if got >= n {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatalf("scheduler never waited on the clock (want %d waiters)", n)
}

// memLocker is an in-process Locker: one holder per name.
type memLocker struct {
	mu   sync.Mutex
	held map[string]bool
	err  error
}

func newMemLocker() *memLocker { return &memLocker{held: map[string]bool{}} }

func (l *memLocker) TryLock(_ context.Context, name string) (func(), bool, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.err != nil {
		return nil, false, l.err
	}
	if l.held[name] {
		return nil, false, nil
	}
	l.held[name] = true
	return func() {
		l.mu.Lock()
		delete(l.held, name)
		l.mu.Unlock()
	}, true, nil
}

type recRow struct {
	Job      string
	Finished bool
	OK       bool
	Rows     int64
	Err      string
}

// memRecorder is an in-memory ops.job_run.
type memRecorder struct {
	mu   sync.Mutex
	rows []*recRow
}

func (r *memRecorder) Start(_ context.Context, job string) (int64, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.rows = append(r.rows, &recRow{Job: job})
	return int64(len(r.rows)), nil
}

func (r *memRecorder) Finish(_ context.Context, id int64, ok bool, rows int64, errText string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	row := r.rows[id-1]
	row.Finished, row.OK, row.Rows, row.Err = true, ok, rows, errText
	return nil
}

func (r *memRecorder) snapshot() []recRow {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]recRow, len(r.rows))
	for i, p := range r.rows {
		out[i] = *p
	}
	return out
}

// metricValue reads one sample from the emsdb registry (0 when absent).
func metricValue(t *testing.T, name, labelName, labelValue string) float64 {
	t.Helper()
	fams, err := metrics.Registry().Gather()
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range fams {
		if f.GetName() != name {
			continue
		}
		for _, m := range f.GetMetric() {
			if labelName == "" {
				if g := m.GetGauge(); g != nil {
					return g.GetValue()
				}
			}
			for _, l := range m.GetLabel() {
				if l.GetName() == labelName && l.GetValue() == labelValue {
					if g := m.GetGauge(); g != nil {
						return g.GetValue()
					}
					return m.GetCounter().GetValue()
				}
			}
		}
	}
	return 0
}
