package replicate

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"
)

// This file holds in-memory fakes of Source and Target for tests of the
// framework and of the streams built on it (H4, H5). The fakes follow the
// same transactional rules as the real engines: a failing write changes
// nothing, and the State advances only with the rows.
//
// Row layout used by FakeSource and FakeTarget: column 0 is the row's time
// (time.Time), columns 1.. are the key columns up to Stream.KeyColumns(); a
// row's identity is the string of all its columns except the last (the
// payload column), so tests can model "same key, changed value".

// ErrInjected is returned by a fake when a failure was injected.
var ErrInjected = errors.New("replicate: injected failure")

// FakeStream is a configurable Stream for tests.
type FakeStream struct {
	StreamName string
	TableName  string
	StreamMode Mode
	Cols       []string
	Every      time.Duration
	Overlap    time.Duration // append: window starts at watermark-Overlap
}

var _ Stream = (*FakeStream)(nil)

// Name implements Stream.
func (f *FakeStream) Name() string { return f.StreamName }

// Table implements Stream.
func (f *FakeStream) Table() string { return f.TableName }

// Mode implements Stream.
func (f *FakeStream) Mode() Mode { return f.StreamMode }

// Columns implements Stream.
func (f *FakeStream) Columns() []string { return f.Cols }

// Cadence implements Stream.
func (f *FakeStream) Cadence() time.Duration { return f.Every }

// Plan implements Stream: from watermark-Overlap (or the epoch) up to srcNow.
func (f *FakeStream) Plan(st State, srcNow time.Time) (Window, bool) {
	from := time.Unix(0, 0).UTC()
	if !st.Watermark.IsZero() {
		from = st.Watermark.Add(-f.Overlap)
	}
	w := Window{From: from, To: srcNow}
	return w, !w.Empty()
}

// identity is the row key: every column but the last, joined.
func identity(r Row) string {
	parts := make([]string, 0, len(r))
	for _, v := range r[:len(r)-1] {
		parts = append(parts, fmt.Sprint(v))
	}
	return strings.Join(parts, "|")
}

func rowTime(r Row) time.Time {
	t, _ := r[0].(time.Time)
	return t
}

// FakeSource serves rows held in memory, ordered by (time, identity).
type FakeSource struct {
	mu   sync.Mutex
	Clk  func() time.Time
	Meta MetaSet
	data map[string][]Row // table -> rows
	// FailNext, when > 0, makes the next that many ReadPage calls fail.
	FailNext int
	Down     bool
}

var _ Source = (*FakeSource)(nil)

// NewFakeSource returns an empty source using clk as its clock.
func NewFakeSource(clk func() time.Time) *FakeSource {
	return &FakeSource{Clk: clk, data: map[string][]Row{}}
}

// Put replaces the rows of a table.
func (s *FakeSource) Put(table string, rows ...Row) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cp := append([]Row(nil), rows...)
	sort.SliceStable(cp, func(i, j int) bool { return rowLess(cp[i], cp[j]) })
	s.data[table] = cp
}

func rowLess(a, b Row) bool {
	if ta, tb := rowTime(a), rowTime(b); !ta.Equal(tb) {
		return ta.Before(tb)
	}
	return identity(a) < identity(b)
}

func cursorOf(r Row) string {
	return rowTime(r).UTC().Format(time.RFC3339Nano) + "#" + identity(r)
}

// Snapshot implements Source.
func (s *FakeSource) Snapshot(context.Context) (Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.Down {
		return nil, ErrInjected
	}
	snap := &fakeSnapshot{now: s.Clk().UTC(), src: s, data: map[string][]Row{}}
	for t, rows := range s.data {
		snap.data[t] = append([]Row(nil), rows...)
	}
	return snap, nil
}

// Ping implements Source.
func (s *FakeSource) Ping(context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.Down {
		return ErrInjected
	}
	return nil
}

// Close implements Source.
func (s *FakeSource) Close() error { return nil }

type fakeSnapshot struct {
	now  time.Time
	src  *FakeSource
	data map[string][]Row
}

func (f *fakeSnapshot) Now() time.Time { return f.now }
func (f *fakeSnapshot) Close() error   { return nil }

func (f *fakeSnapshot) ReadMeta(context.Context) (MetaSet, error) { return f.src.Meta, nil }

func (f *fakeSnapshot) ReadPage(_ context.Context, req PageRequest) (Page, error) {
	f.src.mu.Lock()
	if f.src.FailNext > 0 {
		f.src.FailNext--
		f.src.mu.Unlock()
		return Page{}, ErrInjected
	}
	f.src.mu.Unlock()

	var out []Row
	for _, r := range f.data[req.Stream.Table()] {
		t := rowTime(r)
		if t.Before(req.Window.From) || !t.Before(req.Window.To) {
			continue
		}
		if req.After != "" && cursorOf(r) <= req.After {
			continue
		}
		out = append(out, r)
		if req.Limit > 0 && len(out) == req.Limit {
			break
		}
	}
	pg := Page{Batch: Batch{Columns: req.Stream.Columns(), Rows: out}}
	if len(out) > 0 {
		pg.Next = cursorOf(out[len(out)-1])
	}
	pg.Done = req.Limit <= 0 || len(out) < req.Limit
	return pg, nil
}

// Fingerprint implements Fingerprinter: count and max(time) per table.
func (f *fakeSnapshot) Fingerprint(_ context.Context, r Range) ([]Fingerprint, error) {
	return fingerprintRows(r, f.data[r.Table]), nil
}

func fingerprintRows(r Range, rows []Row) []Fingerprint {
	var n int
	var maxT time.Time
	for _, row := range rows {
		t := rowTime(row)
		if t.Before(r.From) || !t.Before(r.To) {
			continue
		}
		n++
		if t.After(maxT) {
			maxT = t
		}
	}
	if n == 0 {
		return nil
	}
	return []Fingerprint{{Table: r.Table, Day: r.From, Values: map[string]string{
		"count":    fmt.Sprint(n),
		"max_time": maxT.UTC().Format("2006-01-02T15:04:05.000000Z"),
	}}}
}

// FakeTarget is an in-memory Target with transactional behaviour.
type FakeTarget struct {
	mu     sync.Mutex
	rows   map[string]map[string]Row // table -> identity -> row
	states map[string]State
	stage  map[string][]Row // run id -> rows
	Meta   MetaSet

	// FailBefore makes the next that many write calls (Append, Apply,
	// ApplyMeta) fail BEFORE changing anything; FailAfterWrite makes the next
	// that many Append calls fail AFTER the rows would have been written,
	// which the fake rolls back (a killed target mid-transaction).
	FailBefore     int
	FailAfterWrite int
	Down           bool
	Now            func() time.Time
}

var _ Target = (*FakeTarget)(nil)

// NewFakeTarget returns an empty target.
func NewFakeTarget() *FakeTarget {
	return &FakeTarget{
		rows: map[string]map[string]Row{}, states: map[string]State{},
		stage: map[string][]Row{}, Now: time.Now,
	}
}

func (t *FakeTarget) tableLocked(name string) map[string]Row {
	m := t.rows[name]
	if m == nil {
		m = map[string]Row{}
		t.rows[name] = m
	}
	return m
}

// Rows returns a copy of a table's rows ordered by (time, identity).
func (t *FakeTarget) Rows(table string) []Row {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := make([]Row, 0, len(t.rows[table]))
	for _, r := range t.rows[table] {
		out = append(out, r)
	}
	sort.Slice(out, func(i, j int) bool { return rowLess(out[i], out[j]) })
	return out
}

// StagedRuns returns the number of staged runs (for stale-stage tests).
func (t *FakeTarget) StagedRuns() int {
	t.mu.Lock()
	defer t.mu.Unlock()
	return len(t.stage)
}

func (t *FakeTarget) guardLocked() error {
	if t.Down {
		return ErrInjected
	}
	if t.FailBefore > 0 {
		t.FailBefore--
		return ErrInjected
	}
	return nil
}

// LoadState implements Target.
func (t *FakeTarget) LoadState(_ context.Context, stream string) (State, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.Down {
		return State{}, ErrInjected
	}
	st := t.states[stream]
	st.Stream = stream
	return st, nil
}

// ApplyMeta implements Target.
func (t *FakeTarget) ApplyMeta(_ context.Context, m MetaSet) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if err := t.guardLocked(); err != nil {
		return err
	}
	t.Meta = m
	return nil
}

func (t *FakeTarget) advanceLocked(stream string, adv Advance) {
	st := t.states[stream]
	st.Stream = stream
	if !adv.Watermark.IsZero() {
		st.Watermark = adv.Watermark
	}
	st.Cursor = adv.Cursor
	st.UpdatedAt = t.Now().UTC()
	st.LastError = ""
	t.states[stream] = st
}

// Append implements Target.
func (t *FakeTarget) Append(_ context.Context, s Stream, b Batch, adv Advance) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if err := t.guardLocked(); err != nil {
		return 0, err
	}
	if t.FailAfterWrite > 0 {
		t.FailAfterWrite--
		return 0, ErrInjected // rolled back: nothing was applied
	}
	tbl := t.tableLocked(s.Table())
	n := 0
	for _, r := range b.Rows {
		id := identity(r)
		if _, ok := tbl[id]; !ok {
			tbl[id] = r
			n++
		}
	}
	t.advanceLocked(s.Name(), adv)
	return n, nil
}

// Stage implements Target.
func (t *FakeTarget) Stage(_ context.Context, _ Stream, runID string, b Batch) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.Down {
		return ErrInjected
	}
	t.stage[runID] = append(t.stage[runID], b.Rows...)
	return nil
}

// Apply implements Target.
func (t *FakeTarget) Apply(_ context.Context, s Stream, runID string, w Window, adv Advance) (int, int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if err := t.guardLocked(); err != nil {
		return 0, 0, err
	}
	tbl := t.tableLocked(s.Table())
	deleted := 0
	for id, r := range tbl {
		if tm := rowTime(r); !tm.Before(w.From) && tm.Before(w.To) {
			delete(tbl, id)
			deleted++
		}
	}
	staged := t.stage[runID]
	for _, r := range staged {
		tbl[identity(r)] = r
	}
	delete(t.stage, runID)
	t.advanceLocked(s.Name(), adv)
	return deleted, len(staged), nil
}

// PurgeStale implements Target: the fake drops every staged run.
func (t *FakeTarget) PurgeStale(context.Context, time.Duration) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.stage = map[string][]Row{}
	return nil
}

// SaveError implements Target.
func (t *FakeTarget) SaveError(_ context.Context, stream, msg string) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	st := t.states[stream]
	st.Stream, st.LastError = stream, msg
	t.states[stream] = st
	return nil
}

// Fingerprint implements Fingerprinter.
func (t *FakeTarget) Fingerprint(_ context.Context, r Range) ([]Fingerprint, error) {
	return fingerprintRows(r, t.Rows(r.Table)), nil
}

// Ping implements Target.
func (t *FakeTarget) Ping(context.Context) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.Down {
		return ErrInjected
	}
	return nil
}

// Close implements Target.
func (t *FakeTarget) Close() error { return nil }
