package sink

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/store"
)

// isTransient classifies a Store.Write error. Transient errors (connection
// problems, timeouts, cancellation, SQLSTATE classes 08, 40, 53, 57, 58) mean
// the database is unavailable and trigger the outage path. Everything that
// the database or the store rejected because of the rows themselves (any
// other SQLSTATE, store validation, unserialisable event detail) is
// non-transient: the database stays up and the bad rows are isolated.
// Unknown errors are treated as transient, the safe default (rows are
// buffered, never dropped).
func isTransient(err error) bool {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var pe *pgconn.PgError
	if errors.As(err, &pe) {
		if len(pe.Code) < 2 {
			return true
		}
		switch pe.Code[:2] {
		case "08", "40", "53", "57", "58":
			return true
		}
		return false
	}
	var ne net.Error
	if errors.As(err, &ne) {
		return true
	}
	// store.Write errors that are not PgErrors but are caused by the rows.
	return !errors.Is(err, store.ErrInvalidBatch) && !errors.Is(err, store.ErrInvalidEventDetail)
}

func sqlState(err error) string {
	var pe *pgconn.PgError
	if errors.As(err, &pe) {
		return pe.Code
	}
	return ""
}

// writeIsolated writes b. A non-transient failure is bisected until single
// rows fail; those are dead-lettered and the rest is written. It returns a
// non-nil error only for a transient failure (some rows of b may then already
// be committed; replaying them is idempotent).
func (s *Sink) writeIsolated(ctx context.Context, b model.Batch, path store.Path) error {
	res, err := s.st.Write(ctx, b, path)
	if err == nil {
		s.warnSkipped(res)
		return nil
	}
	if isTransient(err) {
		return err
	}
	if b.Len() <= 1 {
		s.deadLetter(b, err, path)
		return nil
	}
	l, r := splitChunk(b, b.Len()/2)
	if err := s.writeIsolated(ctx, l, path); err != nil {
		return err
	}
	return s.writeIsolated(ctx, r, path)
}

type deadRow struct {
	Kind      string         `json:"kind"`
	Time      string         `json:"time"`
	Device    string         `json:"device_id,omitempty"`
	Tag       string         `json:"tag_key,omitempty"`
	Quality   int            `json:"quality"`
	Value     any            `json:"value,omitempty"`
	EventID   string         `json:"event_id,omitempty"`
	EventKind string         `json:"event_kind,omitempty"`
	Detail    map[string]any `json:"detail,omitempty"`
	SQLState  string         `json:"sqlstate,omitempty"`
	Error     string         `json:"error"`
	Path      string         `json:"path"`
}

// deadLetter records rows the database permanently rejects. Row identity (not
// values) is logged; the dead-letter file keeps the full row for recovery.
func (s *Sink) deadLetter(b model.Batch, werr error, path store.Path) {
	var rows []deadRow
	base := deadRow{SQLState: sqlState(werr), Error: werr.Error(), Path: string(path)}
	for _, r := range b.Samples {
		d := base
		d.Kind, d.Time, d.Device, d.Tag, d.Quality = "sample", r.Time.Format("2006-01-02T15:04:05.000Z07:00"), r.DeviceID, r.TagKey, int(r.Quality)
		if r.Value != nil {
			d.Value = *r.Value
		}
		rows = append(rows, d)
	}
	for _, r := range b.Counters {
		d := base
		d.Kind, d.Time, d.Device, d.Tag, d.Quality = "counter", r.Time.Format("2006-01-02T15:04:05.000Z07:00"), r.DeviceID, r.TagKey, int(r.Quality)
		if r.Value != nil {
			d.Value = *r.Value
		}
		rows = append(rows, d)
	}
	for _, a := range b.Aggregates {
		d := base
		d.Kind, d.Time, d.Device, d.Tag, d.Quality = "aggregate", a.Bucket.Format("2006-01-02T15:04:05.000Z07:00"), a.DeviceID, a.TagKey, int(a.Quality)
		if a.Avg != nil {
			d.Value = *a.Avg
		}
		d.Detail = map[string]any{"n_good": a.NGood, "n_total": a.NTotal, "min": a.Min, "max": a.Max}
		rows = append(rows, d)
	}
	for _, e := range b.Events {
		d := base
		d.Kind, d.Time, d.EventID, d.EventKind, d.Detail = "event", e.Time.Format("2006-01-02T15:04:05.000Z07:00"), e.ID.String(), e.Kind, e.Detail
		if e.DeviceID != nil {
			d.Device = *e.DeviceID
		}
		rows = append(rows, d)
	}
	s.addCounter(func(c *Stats) {
		c.DeadLettered += int64(len(rows))
		c.DeadLetteredAggregates += int64(len(b.Aggregates))
	})
	var f *os.File
	if s.cfg.DeadLetterPath != "" {
		var err error
		f, err = os.OpenFile(s.cfg.DeadLetterPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
		if err != nil {
			s.log.Error("sink: cannot open dead-letter file", "path", s.cfg.DeadLetterPath, "err", err)
			f = nil
		}
	}
	if f != nil {
		defer func() { _ = f.Close() }()
	}
	for _, d := range rows {
		s.log.Error("sink: row rejected by database, dead-lettered",
			"kind", d.Kind, "device", d.Device, "tag", d.Tag, "time", d.Time, "event_id", d.EventID,
			"sqlstate", d.SQLState, "err", d.Error, "dead_letter_file", f != nil)
		if f == nil {
			continue
		}
		line, err := json.Marshal(d)
		if err != nil {
			d.Detail = nil
			line, _ = json.Marshal(d)
		}
		if _, err := f.Write(append(line, '\n')); err != nil {
			s.log.Error("sink: dead-letter write failed", "err", err, "row", string(line))
		}
	}
	if f != nil {
		_ = f.Sync()
	}
}
