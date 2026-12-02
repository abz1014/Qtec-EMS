// Package replicate defines the framework interfaces of the PostgreSQL to
// SQL Server replicator (plan sections 5.2 and 11). It holds interfaces and
// plain types only; the concrete streams (H4 append, H5 range-replace) and
// the real Source/Target implementations build on it. The same interfaces
// serve the reverse direction (rollback backfill into PostgreSQL), so nothing
// here may depend on a specific engine.
//
// Contract in one paragraph. A Stream describes one table: its write Mode,
// cadence and the Window of source data to copy in a cycle. A Source opens a
// Snapshot (one consistent, read-only view with a single source clock) and
// the cycle reads pages from it. A Target applies each page in ONE
// transaction that also advances the stream's State (watermark and cursor),
// so a crash or outage can neither skip nor double-apply data. Writes are
// idempotent by primary key; range-replace streams stage rows under a run id
// and swap the whole range in one transaction.
package replicate

import (
	"context"
	"time"
)

// Mode is how a stream writes to the target.
type Mode string

const (
	// ModeMeta upserts site/device/tag rows and inserts config_revision rows
	// that are missing by id; it never deletes. Full copy every cycle.
	ModeMeta Mode = "meta"
	// ModeAppend copies keyset pages after a cursor and inserts the rows that
	// are missing (insert-if-missing). counter_reading, sample_1m, event.
	ModeAppend Mode = "append"
	// ModeRangeReplace stages the rows of a time range and replaces the target
	// range with them in one transaction (energy_1m and the four rollups).
	ModeRangeReplace Mode = "range-replace"
)

// Standard stream names, equal to the keys of sync.streams in emsdb.yaml and
// to the stream column of sync.sync_state.
const (
	StreamMeta           = "meta"
	StreamCounterReading = "counter_reading"
	StreamSample1m       = "sample_1m"
	StreamEvent          = "event"
	StreamEnergy1m       = "energy_1m"
	StreamSample1h       = "sample_1h"
	StreamSample1d       = "sample_1d"
	StreamEnergy1h       = "energy_1h"
	StreamEnergy1d       = "energy_1d"
)

// Row is one row as ordered column values (same order as Batch.Columns).
// Value types: int32/int64, string, bool, float64, time.Time (UTC), nil, and
// decimal text (string) for numeric(20,0).
type Row []any

// Batch is a set of rows of one table with their column names.
type Batch struct {
	Columns []string
	Rows    []Row
}

// Len is the number of rows.
func (b Batch) Len() int { return len(b.Rows) }

// Window is a half-open source time range [From, To). To is derived from the
// snapshot's source clock, never from local time.
type Window struct {
	From time.Time
	To   time.Time
}

// Empty reports whether the window contains no time.
func (w Window) Empty() bool { return !w.From.Before(w.To) }

// State is the persisted progress of a stream (sync.sync_state in the
// target). Cursor is an opaque string produced by the Source (for example
// "<time>|<tag_id>"); only the Source interprets it.
type State struct {
	Stream    string
	Watermark time.Time // zero: nothing copied yet
	Cursor    string
	UpdatedAt time.Time
	LastError string
}

// Advance is the new State values written in the same transaction as a
// write. Zero Watermark leaves the watermark unchanged (mid-window pages).
type Advance struct {
	Watermark time.Time
	Cursor    string
}

// Stream describes one replicated table. Implementations are pure
// descriptions plus window planning; they hold no connections.
type Stream interface {
	// Name is the stream key (see the Stream* constants).
	Name() string
	// Table is the target (and source) table name.
	Table() string
	Mode() Mode
	// Columns is the ordered column list of Batch rows for this stream.
	Columns() []string
	// Cadence is how often the stream runs.
	Cadence() time.Duration
	// Plan returns the window to copy this cycle given the persisted state and
	// the snapshot's source clock. ok is false when nothing is due.
	Plan(st State, srcNow time.Time) (w Window, ok bool)
}

// PageRequest asks a Snapshot for the next page of a stream.
type PageRequest struct {
	Stream Stream
	Window Window
	// After is the cursor returned by the previous page; empty for the first.
	After string
	// Limit is the maximum number of rows (sync.batch_rows).
	Limit int
}

// Page is one keyset page. Next is the cursor to pass as After; Done is true
// when the window is exhausted.
type Page struct {
	Batch Batch
	Next  string
	Done  bool
}

// MetaSet is the full content of the meta stream, in apply order.
type MetaSet struct {
	Sites           Batch
	Devices         Batch
	Tags            Batch
	ConfigRevisions Batch
}

// Range selects rows of a table for fingerprinting or resync.
type Range struct {
	Table  string
	From   time.Time // inclusive, UTC
	To     time.Time // exclusive, UTC
	TagIDs []int32   // empty: all tags
}

// Fingerprint is the engine-independent aggregate of one (table, tag, day).
// Values hold exact aggregates as decimal text (count, sums, min/max, max
// time as RFC 3339 with microseconds) keyed by the names in plan section 5.2.
type Fingerprint struct {
	Table  string
	TagID  int32     // 0 for tables without a tag (event)
	Day    time.Time // start of the Asia/Karachi day, in UTC
	Values map[string]string
}

// Fingerprinter computes fingerprints over a range. Source snapshots and
// targets both implement it so reconcile compares like with like.
type Fingerprinter interface {
	Fingerprint(ctx context.Context, r Range) ([]Fingerprint, error)
}

// Source is the read side (PostgreSQL in the hybrid; the target engine for a
// reverse backfill). It is a factory of consistent snapshots.
type Source interface {
	// Snapshot opens a REPEATABLE READ, read-only view. The caller must Close
	// it. Everything read from one snapshot is mutually consistent.
	Snapshot(ctx context.Context) (Snapshot, error)
	Ping(ctx context.Context) error
	Close() error
}

// Snapshot is one consistent read-only view of the source.
type Snapshot interface {
	Fingerprinter
	// Now is the source clock (now()) at snapshot start; every window of the
	// cycle is computed from it.
	Now() time.Time
	// ReadMeta returns the full meta set.
	ReadMeta(ctx context.Context) (MetaSet, error)
	// ReadPage returns the next page of an append or range-replace stream.
	ReadPage(ctx context.Context, req PageRequest) (Page, error)
	Close() error
}

// Target is the write side. Every method that writes data is one target
// transaction; none may leave partial effects when it returns an error.
type Target interface {
	Fingerprinter

	// LoadState returns the stored state of a stream (zero Watermark when the
	// stream has never run).
	LoadState(ctx context.Context, stream string) (State, error)

	// ApplyMeta upserts site/device/tag and inserts missing config_revision
	// rows in dependency order, in one transaction. Never deletes.
	ApplyMeta(ctx context.Context, m MetaSet) error

	// Append inserts the rows that are missing (by primary key) and, in the
	// same transaction, advances the stream's State. It returns the number of
	// rows actually inserted.
	Append(ctx context.Context, s Stream, b Batch, adv Advance) (inserted int, err error)

	// Stage adds rows to the staging area of run runID (many calls per run).
	Stage(ctx context.Context, s Stream, runID string, b Batch) error

	// Apply replaces the target rows of w (restricted to the staged tags when
	// the stream is per-tag) with the staged rows of runID, clears the stage and
	// advances the State, all in one transaction. It returns rows deleted and
	// inserted. An error leaves the old range intact.
	Apply(ctx context.Context, s Stream, runID string, w Window, adv Advance) (deleted, inserted int, err error)

	// PurgeStale removes staged rows of runs older than olderThan (crash
	// between Stage and Apply). Called at startup and hourly.
	PurgeStale(ctx context.Context, olderThan time.Duration) error

	// SaveError stores the last error text of a stream in its State.
	SaveError(ctx context.Context, stream, msg string) error

	Ping(ctx context.Context) error
	Close() error
}
