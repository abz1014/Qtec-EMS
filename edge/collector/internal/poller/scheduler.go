package poller

import (
	"container/heap"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
)

// task is one (device, block) poll with its next due time.
type task struct {
	dev *registry.Device
	blk *registry.Block
	due time.Time
	seq int // insertion order, the tie-break for equal due times
	// again: a slow block that did not get its read for this minute; it is read
	// as soon as the meter's main read works again.
	again bool
}

func (t *task) slow() bool { return t.blk.Rate == config.RateSlow }

type taskHeap []*task

func (h taskHeap) Len() int { return len(h) }
func (h taskHeap) Less(i, j int) bool {
	if h[i].due.Equal(h[j].due) {
		return h[i].seq < h[j].seq
	}
	return h[i].due.Before(h[j].due)
}
func (h taskHeap) Swap(i, j int) { h[i], h[j] = h[j], h[i] }
func (h *taskHeap) Push(x any)   { *h = append(*h, x.(*task)) }
func (h *taskHeap) Pop() any {
	old := *h
	n := len(old)
	t := old[n-1]
	old[n-1] = nil
	*h = old[:n-1]
	return t
}

// scheduler is a min-heap of tasks keyed by due time. Not goroutine-safe: it
// belongs to one worker goroutine.
type scheduler struct {
	h    taskHeap
	held []*task // blocks of silent meters, out of the queue until release
	fast time.Duration
	slow time.Duration
}

// newScheduler queues every block of devs, all due at start (the first slow
// read happens immediately so counters get a baseline; later ones are aligned).
func newScheduler(devs []*registry.Device, fast, slow time.Duration, start time.Time) *scheduler {
	s := &scheduler{fast: fast, slow: slow}
	seq := 0
	for _, d := range devs {
		for _, b := range d.Blocks {
			s.h = append(s.h, &task{dev: d, blk: b, due: start, seq: seq})
			seq++
		}
	}
	heap.Init(&s.h)
	return s
}

func (s *scheduler) len() int { return len(s.h) }

// peek returns the earliest task without removing it, or nil.
func (s *scheduler) peek() *task {
	if len(s.h) == 0 {
		return nil
	}
	return s.h[0]
}

// pop removes and returns the earliest task.
func (s *scheduler) pop() *task { return heap.Pop(&s.h).(*task) }

// expedite makes every slow task of dev due no later than now. It is used
// when a device comes back from offline so its slow tags (demand, counters)
// are refreshed at once instead of staying comm_fail until the next slow tick.
func (s *scheduler) expedite(dev *registry.Device, now time.Time) {
	changed := false
	for _, t := range s.h {
		if t.dev == dev && t.slow() && t.due.After(now) {
			t.due = now
			changed = true
		}
	}
	if changed {
		heap.Init(&s.h)
	}
}

// hold takes t (already popped) out of the queue until release. Its due time
// stays as it is, so after release it is due at once.
func (s *scheduler) hold(t *task) {
	s.held = append(s.held, t)
}

// release queues the held tasks of dev again, with their old due time.
func (s *scheduler) release(dev *registry.Device) {
	kept := s.held[:0]
	for _, t := range s.held {
		if t.dev == dev {
			heap.Push(&s.h, t)
		} else {
			kept = append(kept, t)
		}
	}
	clear(s.held[len(kept):])
	s.held = kept
}

// expediteAgain is expedite for the tasks of dev that are marked again.
func (s *scheduler) expediteAgain(dev *registry.Device, now time.Time) {
	changed := false
	for _, t := range s.h {
		if t.dev == dev && t.again && t.due.After(now) {
			t.due = now
			changed = true
		}
	}
	if changed {
		heap.Init(&s.h)
	}
}

// alignNext returns the first multiple of iv strictly after t.
func alignNext(t time.Time, iv time.Duration) time.Time {
	return t.Truncate(iv).Add(iv)
}

// reschedule queues t for its next run. at is the time t was taken from the
// heap. Normally the next due time is the old one plus iv (aligned: the next
// wall-clock multiple of iv). If t was late by more than iv the next due time
// jumps to the first slot after at (no burst catch-up) and overrun is true.
func (s *scheduler) reschedule(t *task, at time.Time, iv time.Duration, aligned bool) (overrun bool) {
	late := at.Sub(t.due)
	overrun = late > iv
	switch {
	case aligned && overrun:
		t.due = alignNext(at, iv)
	case aligned:
		t.due = alignNext(t.due, iv)
	case overrun:
		t.due = t.due.Add((late/iv + 1) * iv)
	default:
		t.due = t.due.Add(iv)
	}
	heap.Push(&s.h, t)
	return overrun
}
