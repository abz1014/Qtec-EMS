// Package buffer is an on-disk SQLite buffer that holds rows while PostgreSQL
// is unavailable. It enforces a size cap by evicting the oldest rows.
package buffer

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	_ "modernc.org/sqlite" // database/sql driver "sqlite"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/decode"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/metrics"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
)

const (
	kindSample  = 0
	kindCounter = 1
	kindEvent   = 2
	kindAgg     = 3

	// schemaVersion is the current PRAGMA user_version. v0 is the Phase 2a
	// layout (no aggregate columns); v1 adds fmin, fmax, n_good, n_total.
	schemaVersion = 1

	evictChunk = 1000
)

var kindNames = [4]string{metrics.TableSample, metrics.TableCounter, metrics.TableEvent, metrics.TableAggregate}

// Evicted reports how many rows of each kind an Append evicted.
type Evicted struct {
	Samples, Counters, Events, Aggregates int
}

// Total returns the total number of evicted rows.
func (e Evicted) Total() int { return e.Samples + e.Counters + e.Events + e.Aggregates }

// Stats is a snapshot of buffer contents.
type Stats struct {
	Samples, Counters, Events, Aggregates int
	UsedBytes                             int64
}

// Rows returns the total number of buffered rows.
func (s Stats) Rows() int { return s.Samples + s.Counters + s.Events + s.Aggregates }

// Buffer is a size-capped SQLite row buffer. It is safe for concurrent use.
type Buffer struct {
	mu       sync.Mutex
	db       *sql.DB
	maxBytes int64

	factors map[quality.Key]*big.Rat // set by ConvertCounters
	// heldUpTo is non-zero after a failed conversion: counter rows up to this
	// id are neither replayed nor acknowledged until a restart converts them.
	heldUpTo int64
}

// Open opens or creates the buffer database at path, creating parent
// directories. maxBytes is the size cap on used database bytes.
func Open(path string, maxBytes int64) (*Buffer, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, fmt.Errorf("buffer: create dir: %w", err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, fmt.Errorf("buffer: open: %w", err)
	}
	db.SetMaxOpenConns(1)
	ctx := context.Background()
	// auto_vacuum must be set before any table exists in a new file.
	for _, stmt := range []string{
		`PRAGMA busy_timeout=5000`,
		`PRAGMA auto_vacuum=INCREMENTAL`,
		`PRAGMA journal_mode=WAL`,
		`PRAGMA synchronous=FULL`,
	} {
		if _, err := db.ExecContext(ctx, stmt); err != nil {
			_ = db.Close()
			return nil, fmt.Errorf("buffer: init %q: %w", firstWord(stmt), err)
		}
	}
	if err := migrate(ctx, db); err != nil {
		_ = db.Close()
		return nil, err
	}
	b := &Buffer{db: db, maxBytes: maxBytes}
	b.updateMetrics(ctx)
	return b, nil
}

// migrate creates the schema in a new file at the current version, or upgrades
// an older file, all in one transaction.
func migrate(ctx context.Context, db *sql.DB) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("buffer: migrate begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var ver int
	if err := tx.QueryRowContext(ctx, `PRAGMA user_version`).Scan(&ver); err != nil {
		return fmt.Errorf("buffer: read user_version: %w", err)
	}
	var tables int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='rows'`).Scan(&tables); err != nil {
		return fmt.Errorf("buffer: inspect schema: %w", err)
	}
	if ver > schemaVersion {
		return fmt.Errorf("buffer: file schema version %d is newer than supported %d", ver, schemaVersion)
	}
	var stmts []string
	switch {
	case tables == 0:
		stmts = []string{`CREATE TABLE rows(
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			kind INTEGER NOT NULL,
			time_ms INTEGER NOT NULL,
			device_id TEXT,
			tag_key TEXT,
			fval REAL,
			ival INTEGER,
			quality INTEGER,
			event_id TEXT,
			event_kind TEXT,
			detail TEXT,
			fmin REAL,
			fmax REAL,
			n_good INTEGER,
			n_total INTEGER,
			counter_factor TEXT)`}
	case ver == 0:
		stmts = []string{
			`ALTER TABLE rows ADD COLUMN fmin REAL`,
			`ALTER TABLE rows ADD COLUMN fmax REAL`,
			`ALTER TABLE rows ADD COLUMN n_good INTEGER`,
			`ALTER TABLE rows ADD COLUMN n_total INTEGER`,
		}
	}
	// counter_factor is the factor a counter row's value was made with; NULL =
	// the raw register value (see ConvertCounters). It is added without a new user_version so that an older
	// collector, after a rollback, can still open the file.
	if tables != 0 {
		var has int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM pragma_table_info('rows') WHERE name='counter_factor'`).Scan(&has); err != nil {
			return fmt.Errorf("buffer: inspect columns: %w", err)
		}
		if has == 0 {
			stmts = append(stmts, `ALTER TABLE rows ADD COLUMN counter_factor TEXT`)
		}
	}
	stmts = append(stmts, `CREATE INDEX IF NOT EXISTS rows_kind_id ON rows(kind, id)`)
	if tables == 0 || ver == 0 {
		stmts = append(stmts, fmt.Sprintf(`PRAGMA user_version=%d`, schemaVersion))
	}
	for _, stmt := range stmts {
		if _, err := tx.ExecContext(ctx, stmt); err != nil {
			return fmt.Errorf("buffer: migrate %q: %w", firstWord(stmt), err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("buffer: migrate commit: %w", err)
	}
	return nil
}

func firstWord(s string) string {
	if len(s) > 40 {
		return s[:40]
	}
	return s
}

// ConvertCounters brings every buffered counter row to the factor its tag has
// now (value = register x factor) and remembers the factors for the rows
// appended later. A row from a collector without the conversion holds the raw
// register value; a row made with another factor (the template changed during a
// database outage) is rescaled through its register value. A row made with a
// factor below 1 was rounded, cannot be rescaled and is dropped. Rows of tags
// that are not in factors are left as they are. A result outside int64 becomes
// a bad value.
//
// It runs in one transaction, so an interrupted run changes nothing and a
// second run finds nothing to do. When it fails, the counter rows already in
// the buffer are held back (not replayed, not deleted) until a later start.
func (b *Buffer) ConvertCounters(ctx context.Context, factors map[quality.Key]*big.Rat) (converted, dropped int, err error) {
	b.mu.Lock()
	defer b.mu.Unlock()

	b.factors, b.heldUpTo = factors, 0
	var last int64
	if err := b.db.QueryRowContext(ctx, `SELECT COALESCE(MAX(id),0) FROM rows`).Scan(&last); err != nil {
		last = math.MaxInt64
	}
	converted, dropped, err = b.convertCounters(ctx)
	if err != nil {
		b.heldUpTo = last
		return 0, 0, err
	}
	return converted, dropped, nil
}

func (b *Buffer) convertCounters(ctx context.Context) (converted, dropped int, err error) {
	tx, err := b.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, 0, fmt.Errorf("buffer: convert begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	type row struct {
		id       int64
		dev, tag sql.NullString
		val      sql.NullInt64
		factor   sql.NullString
	}
	rs, err := tx.QueryContext(ctx, `SELECT id,device_id,tag_key,ival,counter_factor FROM rows WHERE kind=?`, kindCounter)
	if err != nil {
		return 0, 0, fmt.Errorf("buffer: convert read: %w", err)
	}
	var old []row
	for rs.Next() {
		var r row
		if err := rs.Scan(&r.id, &r.dev, &r.tag, &r.val, &r.factor); err != nil {
			_ = rs.Close()
			return 0, 0, fmt.Errorf("buffer: convert scan: %w", err)
		}
		m := b.factors[quality.Key{Device: r.dev.String, Tag: r.tag.String}]
		if m == nil {
			continue
		}
		// a row without a saved factor is already right for a factor of 1: skipped, or a full buffer is read into
		// memory and rewritten at every start
		have := big.NewRat(1, 1).RatString()
		if r.factor.Valid {
			have = r.factor.String
		}
		if have != m.RatString() {
			old = append(old, r)
		}
	}
	if err := rs.Close(); err != nil {
		return 0, 0, fmt.Errorf("buffer: convert read: %w", err)
	}
	if err := rs.Err(); err != nil {
		return 0, 0, fmt.Errorf("buffer: convert read: %w", err)
	}
	one := big.NewRat(1, 1)
	for _, r := range old {
		m := b.factors[quality.Key{Device: r.dev.String, Tag: r.tag.String}]
		from := one // NULL: the raw register value
		if r.factor.Valid {
			f, ok := new(big.Rat).SetString(r.factor.String)
			if !ok || f.Sign() <= 0 {
				f = new(big.Rat) // unreadable: cannot be rescaled
			}
			from = f
		}
		q := `UPDATE rows SET counter_factor=? WHERE id=?`
		args := []any{m.RatString(), r.id}
		if r.val.Valid {
			raw, ok := r.val.Int64, true
			if from.Cmp(one) != 0 {
				if from.Cmp(one) < 0 {
					if _, err := tx.ExecContext(ctx, `DELETE FROM rows WHERE id=?`, r.id); err != nil {
						return 0, 0, fmt.Errorf("buffer: convert drop: %w", err)
					}
					dropped++
					continue
				}
				raw, ok = decode.Whole(raw, new(big.Rat).Inv(from))
			}
			v := int64(0)
			if ok {
				v, ok = decode.Whole(raw, m)
			}
			switch {
			case !ok:
				q = `UPDATE rows SET ival=NULL, quality=?, counter_factor=? WHERE id=?`
				args = []any{int(model.QualityBadValue), m.RatString(), r.id}
				converted++
			case v != r.val.Int64:
				q = `UPDATE rows SET ival=?, counter_factor=? WHERE id=?`
				args = []any{v, m.RatString(), r.id}
				converted++
			}
		}
		if _, err := tx.ExecContext(ctx, q, args...); err != nil {
			return 0, 0, fmt.Errorf("buffer: convert row: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, 0, fmt.Errorf("buffer: convert commit: %w", err)
	}
	return converted, dropped, nil
}

// Close closes the database.
func (b *Buffer) Close() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.db.Close()
}

// Append stores the batch in one transaction, then enforces the size cap.
func (b *Buffer) Append(ctx context.Context, batch model.Batch) (Evicted, error) {
	b.mu.Lock()
	defer b.mu.Unlock()

	if batch.Len() > 0 {
		if err := b.insert(ctx, batch); err != nil {
			return Evicted{}, err
		}
	}
	ev, err := b.enforceCap(ctx)
	b.updateMetrics(ctx)
	return ev, err
}

func (b *Buffer) insert(ctx context.Context, batch model.Batch) error {
	tx, err := b.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("buffer: begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if len(batch.Samples) > 0 {
		st, err := tx.PrepareContext(ctx, `INSERT INTO rows(kind,time_ms,device_id,tag_key,fval,quality) VALUES(?,?,?,?,?,?)`)
		if err != nil {
			return fmt.Errorf("buffer: prepare: %w", err)
		}
		for _, s := range batch.Samples {
			var f any
			if s.Value != nil {
				f = *s.Value
			}
			if _, err := st.ExecContext(ctx, kindSample, s.Time.UnixMilli(), s.DeviceID, s.TagKey, f, int(s.Quality)); err != nil {
				_ = st.Close()
				return fmt.Errorf("buffer: insert sample: %w", err)
			}
		}
		_ = st.Close()
	}
	if len(batch.Counters) > 0 {
		st, err := tx.PrepareContext(ctx, `INSERT INTO rows(kind,time_ms,device_id,tag_key,ival,quality,counter_factor) VALUES(?,?,?,?,?,?,?)`)
		if err != nil {
			return fmt.Errorf("buffer: prepare: %w", err)
		}
		for _, c := range batch.Counters {
			var v any
			if c.Value != nil {
				v = *c.Value
			}
			var factor any
			if m := b.factors[quality.Key{Device: c.DeviceID, Tag: c.TagKey}]; m != nil {
				factor = m.RatString()
			}
			if _, err := st.ExecContext(ctx, kindCounter, c.Time.UnixMilli(), c.DeviceID, c.TagKey, v, int(c.Quality), factor); err != nil {
				_ = st.Close()
				return fmt.Errorf("buffer: insert counter: %w", err)
			}
		}
		_ = st.Close()
	}
	if len(batch.Events) > 0 {
		st, err := tx.PrepareContext(ctx, `INSERT INTO rows(kind,time_ms,device_id,event_id,event_kind,detail) VALUES(?,?,?,?,?,?)`)
		if err != nil {
			return fmt.Errorf("buffer: prepare: %w", err)
		}
		for _, e := range batch.Events {
			detail := e.Detail
			if detail == nil {
				detail = map[string]any{}
			}
			js, err := json.Marshal(detail)
			if err != nil {
				_ = st.Close()
				return fmt.Errorf("buffer: marshal event detail: %w", err)
			}
			var dev any
			if e.DeviceID != nil {
				dev = *e.DeviceID
			}
			if _, err := st.ExecContext(ctx, kindEvent, e.Time.UnixMilli(), dev, e.ID.String(), e.Kind, string(js)); err != nil {
				_ = st.Close()
				return fmt.Errorf("buffer: insert event: %w", err)
			}
		}
		_ = st.Close()
	}
	if len(batch.Aggregates) > 0 {
		st, err := tx.PrepareContext(ctx, `INSERT INTO rows(kind,time_ms,device_id,tag_key,fval,fmin,fmax,n_good,n_total,quality) VALUES(?,?,?,?,?,?,?,?,?,?)`)
		if err != nil {
			return fmt.Errorf("buffer: prepare: %w", err)
		}
		for _, a := range batch.Aggregates {
			if _, err := st.ExecContext(ctx, kindAgg, a.Bucket.UnixMilli(), a.DeviceID, a.TagKey,
				nullable(a.Avg), nullable(a.Min), nullable(a.Max), a.NGood, a.NTotal, int(a.Quality)); err != nil {
				_ = st.Close()
				return fmt.Errorf("buffer: insert aggregate: %w", err)
			}
		}
		_ = st.Close()
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("buffer: commit: %w", err)
	}
	return nil
}

func nullable(p *float64) any {
	if p == nil {
		return nil
	}
	return *p
}

func (b *Buffer) usedBytes(ctx context.Context) (int64, error) {
	var pages, free, size int64
	if err := b.db.QueryRowContext(ctx, `PRAGMA page_count`).Scan(&pages); err != nil {
		return 0, err
	}
	if err := b.db.QueryRowContext(ctx, `PRAGMA freelist_count`).Scan(&free); err != nil {
		return 0, err
	}
	if err := b.db.QueryRowContext(ctx, `PRAGMA page_size`).Scan(&size); err != nil {
		return 0, err
	}
	return (pages - free) * size, nil
}

func (b *Buffer) enforceCap(ctx context.Context) (Evicted, error) {
	var ev Evicted
	used, err := b.usedBytes(ctx)
	if err != nil {
		return ev, fmt.Errorf("buffer: size: %w", err)
	}
	if used <= b.maxBytes {
		return ev, nil
	}
	counts := [4]*int{&ev.Samples, &ev.Aggregates, &ev.Events, &ev.Counters}
	order := [4]int{kindSample, kindAgg, kindEvent, kindCounter}
	for i, kind := range order {
		for used > b.maxBytes {
			res, err := b.db.ExecContext(ctx,
				`DELETE FROM rows WHERE id IN (SELECT id FROM rows WHERE kind=? ORDER BY id LIMIT ?)`, kind, evictChunk)
			if err != nil {
				return ev, fmt.Errorf("buffer: evict: %w", err)
			}
			n, _ := res.RowsAffected()
			if n == 0 {
				break
			}
			*counts[i] += int(n)
			metrics.BufferDroppedRows.WithLabelValues(kindNames[kind]).Add(float64(n))
			if kind == kindCounter {
				slog.Error("buffer over size cap, evicting counter rows (last resort)", "rows", n, "max_bytes", b.maxBytes)
			}
			if used, err = b.usedBytes(ctx); err != nil {
				return ev, fmt.Errorf("buffer: size: %w", err)
			}
		}
	}
	if _, err := b.db.ExecContext(ctx, `PRAGMA incremental_vacuum`); err != nil {
		return ev, fmt.Errorf("buffer: vacuum: %w", err)
	}
	return ev, nil
}

// Peek returns up to limit of the oldest buffered rows (by id, across kinds)
// and the id of the newest returned row. lastID is 0 when the buffer is empty.
func (b *Buffer) Peek(ctx context.Context, limit int) (model.Batch, int64, error) {
	b.mu.Lock()
	defer b.mu.Unlock()

	var out model.Batch
	var lastID int64
	rs, err := b.db.QueryContext(ctx,
		`SELECT id,kind,time_ms,device_id,tag_key,fval,ival,quality,event_id,event_kind,detail,fmin,fmax,n_good,n_total FROM rows
		 WHERE NOT (kind=? AND id<=?) ORDER BY id LIMIT ?`, kindCounter, b.heldUpTo, limit)
	if err != nil {
		return out, 0, fmt.Errorf("buffer: peek: %w", err)
	}
	defer func() { _ = rs.Close() }()
	for rs.Next() {
		var (
			id, kind, ms             int64
			dev, tag, eid, ekind, dt sql.NullString
			fv, fmin, fmax           sql.NullFloat64
			iv, q, ng, nt            sql.NullInt64
		)
		if err := rs.Scan(&id, &kind, &ms, &dev, &tag, &fv, &iv, &q, &eid, &ekind, &dt, &fmin, &fmax, &ng, &nt); err != nil {
			return model.Batch{}, 0, fmt.Errorf("buffer: scan: %w", err)
		}
		lastID = id
		t := time.UnixMilli(ms).UTC()
		switch kind {
		case kindSample:
			s := model.Sample{Time: t, DeviceID: dev.String, TagKey: tag.String, Quality: model.Quality(q.Int64)}
			if fv.Valid {
				v := fv.Float64
				s.Value = &v
			}
			out.Samples = append(out.Samples, s)
		case kindCounter:
			c := model.CounterReading{Time: t, DeviceID: dev.String, TagKey: tag.String, Quality: model.Quality(q.Int64)}
			if iv.Valid {
				v := iv.Int64
				c.Value = &v
			}
			out.Counters = append(out.Counters, c)
		case kindAgg:
			a := model.Aggregate{Bucket: t, DeviceID: dev.String, TagKey: tag.String,
				NGood: int32(ng.Int64), NTotal: int32(nt.Int64), Quality: model.Quality(q.Int64)}
			if fv.Valid {
				v := fv.Float64
				a.Avg = &v
			}
			if fmin.Valid {
				v := fmin.Float64
				a.Min = &v
			}
			if fmax.Valid {
				v := fmax.Float64
				a.Max = &v
			}
			out.Aggregates = append(out.Aggregates, a)
		case kindEvent:
			uid, err := uuid.Parse(eid.String)
			if err != nil {
				return model.Batch{}, 0, fmt.Errorf("buffer: bad event id %q: %w", eid.String, err)
			}
			e := model.Event{ID: uid, Time: t, Kind: ekind.String, Detail: map[string]any{}}
			if dev.Valid {
				d := dev.String
				e.DeviceID = &d
			}
			if dt.Valid && dt.String != "" {
				// UseNumber keeps numbers lossless (json.Number) instead of float64.
				dec := json.NewDecoder(strings.NewReader(dt.String))
				dec.UseNumber()
				if err := dec.Decode(&e.Detail); err != nil {
					return model.Batch{}, 0, fmt.Errorf("buffer: bad event detail: %w", err)
				}
				if e.Detail == nil {
					e.Detail = map[string]any{}
				}
			}
			out.Events = append(out.Events, e)
		default:
			return model.Batch{}, 0, errors.New("buffer: unknown row kind")
		}
	}
	if err := rs.Err(); err != nil {
		return model.Batch{}, 0, fmt.Errorf("buffer: peek: %w", err)
	}
	return out, lastID, nil
}

// Ack deletes all rows with id <= upToID.
func (b *Buffer) Ack(ctx context.Context, upToID int64) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if _, err := b.db.ExecContext(ctx, `DELETE FROM rows WHERE id<=? AND NOT (kind=? AND id<=?)`, upToID, kindCounter, b.heldUpTo); err != nil {
		return fmt.Errorf("buffer: ack: %w", err)
	}
	if _, err := b.db.ExecContext(ctx, `PRAGMA incremental_vacuum`); err != nil {
		return fmt.Errorf("buffer: vacuum: %w", err)
	}
	b.updateMetrics(ctx)
	return nil
}

// Stats returns current row counts per kind and used bytes. On a database
// error it returns the zero value.
func (b *Buffer) Stats() Stats {
	b.mu.Lock()
	defer b.mu.Unlock()
	s, _ := b.stats(context.Background())
	return s
}

func (b *Buffer) stats(ctx context.Context) (Stats, error) {
	var s Stats
	rs, err := b.db.QueryContext(ctx, `SELECT kind, COUNT(*) FROM rows GROUP BY kind`)
	if err != nil {
		return Stats{}, err
	}
	defer func() { _ = rs.Close() }()
	for rs.Next() {
		var k, n int
		if err := rs.Scan(&k, &n); err != nil {
			return Stats{}, err
		}
		switch k {
		case kindSample:
			s.Samples = n
		case kindCounter:
			s.Counters = n
		case kindEvent:
			s.Events = n
		case kindAgg:
			s.Aggregates = n
		}
	}
	if err := rs.Err(); err != nil {
		return Stats{}, err
	}
	_ = rs.Close()
	s.UsedBytes, err = b.usedBytes(ctx)
	return s, err
}

func (b *Buffer) updateMetrics(ctx context.Context) {
	s, err := b.stats(ctx)
	if err != nil {
		return
	}
	metrics.BufferRows.WithLabelValues(kindNames[kindSample]).Set(float64(s.Samples))
	metrics.BufferRows.WithLabelValues(kindNames[kindCounter]).Set(float64(s.Counters))
	metrics.BufferRows.WithLabelValues(kindNames[kindEvent]).Set(float64(s.Events))
	metrics.BufferRows.WithLabelValues(kindNames[kindAgg]).Set(float64(s.Aggregates))
	metrics.BufferBytes.Set(float64(s.UsedBytes))
}
