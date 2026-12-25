package pg

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/metrics"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
)

// sampleArrays are the unnest inputs for the sample statement.
type sampleArrays struct {
	times   []time.Time
	devices []string
	keys    []string
	values  []*float64
	quality []int16
}

type counterArrays struct {
	times   []time.Time
	devices []string
	keys    []string
	values  []*int64
	quality []int16
}

type aggregateArrays struct {
	buckets []time.Time
	devices []string
	keys    []string
	avg     []*float64
	min     []*float64
	max     []*float64
	nGood   []int32
	nTotal  []int32
	quality []int16
}

type eventArrays struct {
	ids     []string
	times   []time.Time
	devices []*string
	kinds   []string
	details []string
}

func buildSampleArrays(in []model.Sample) sampleArrays {
	n := len(in)
	a := sampleArrays{
		times: make([]time.Time, n), devices: make([]string, n), keys: make([]string, n),
		values: make([]*float64, n), quality: make([]int16, n),
	}
	for i, s := range in {
		a.times[i], a.devices[i], a.keys[i], a.values[i], a.quality[i] = s.Time.UTC(), s.DeviceID, s.TagKey, s.Value, int16(s.Quality)
	}
	return a
}

func buildCounterArrays(in []model.CounterReading) counterArrays {
	n := len(in)
	a := counterArrays{
		times: make([]time.Time, n), devices: make([]string, n), keys: make([]string, n),
		values: make([]*int64, n), quality: make([]int16, n),
	}
	for i, c := range in {
		a.times[i], a.devices[i], a.keys[i], a.values[i], a.quality[i] = c.Time.UTC(), c.DeviceID, c.TagKey, c.Value, int16(c.Quality)
	}
	return a
}

func buildAggregateArrays(in []model.Aggregate) aggregateArrays {
	n := len(in)
	a := aggregateArrays{
		buckets: make([]time.Time, n), devices: make([]string, n), keys: make([]string, n),
		avg: make([]*float64, n), min: make([]*float64, n), max: make([]*float64, n),
		nGood: make([]int32, n), nTotal: make([]int32, n), quality: make([]int16, n),
	}
	for i, g := range in {
		a.buckets[i], a.devices[i], a.keys[i] = g.Bucket.UTC(), g.DeviceID, g.TagKey
		a.avg[i], a.min[i], a.max[i] = g.Avg, g.Min, g.Max
		a.nGood[i], a.nTotal[i], a.quality[i] = g.NGood, g.NTotal, int16(g.Quality)
	}
	return a
}

func buildEventArrays(in []model.Event) (eventArrays, error) {
	n := len(in)
	a := eventArrays{
		ids: make([]string, n), times: make([]time.Time, n), devices: make([]*string, n),
		kinds: make([]string, n), details: make([]string, n),
	}
	for i, e := range in {
		d := e.Detail
		if d == nil {
			d = map[string]any{}
		}
		b, err := json.Marshal(d)
		if err != nil {
			return a, fmt.Errorf("event %s detail: %w: %w", e.ID, storage.ErrInvalidEventDetail, err)
		}
		a.ids[i], a.times[i], a.devices[i], a.kinds[i], a.details[i] = e.ID.String(), e.Time.UTC(), e.DeviceID, e.Kind, string(b)
	}
	return a, nil
}

// The CTE form lets one statement insert and count the rows whose tag is
// missing. ON CONFLICT DO NOTHING also tolerates duplicates inside one batch.
const insertSamplesSQL = `
WITH r AS (
  SELECT * FROM unnest($1::timestamptz[], $2::text[], $3::text[], $4::float8[], $5::smallint[])
    AS r(time, device_id, key, value, quality)
), j AS (
  SELECT r.time, t.id AS tag_id, r.value, r.quality
  FROM r LEFT JOIN tag t ON t.device_id = r.device_id AND t.key = r.key
), ins AS (
  INSERT INTO sample (time, tag_id, value, quality)
  SELECT time, tag_id, value, quality FROM j WHERE tag_id IS NOT NULL
  ON CONFLICT (tag_id, time) DO NOTHING
  RETURNING 1
)
SELECT (SELECT count(*) FROM ins), (SELECT count(*) FROM j WHERE tag_id IS NULL)`

const insertCountersSQL = `
WITH r AS (
  SELECT * FROM unnest($1::timestamptz[], $2::text[], $3::text[], $4::bigint[], $5::smallint[])
    AS r(time, device_id, key, value, quality)
), j AS (
  SELECT r.time, t.id AS tag_id, r.value, r.quality
  FROM r LEFT JOIN tag t ON t.device_id = r.device_id AND t.key = r.key
), held AS (
  SELECT id FROM tag WHERE meta ? 'pending_unit' -- held counters, see sync.go
), ins AS (
  INSERT INTO counter_reading (time, tag_id, value, quality)
  SELECT time, tag_id, value::numeric, quality FROM j WHERE tag_id IS NOT NULL
    AND tag_id NOT IN (SELECT id FROM held)
  ON CONFLICT (tag_id, time) DO NOTHING
  RETURNING 1
)
SELECT (SELECT count(*) FROM ins), (SELECT count(*) FROM j WHERE tag_id IS NULL),
       (SELECT count(*) FROM j WHERE tag_id IN (SELECT id FROM held))`

const insertEventsSQL = `
WITH r AS (
  SELECT * FROM unnest($1::text[], $2::timestamptz[], $3::text[], $4::text[], $5::text[])
    AS r(id, time, device_id, kind, detail)
), j AS (
  SELECT r.*, d.id AS known_device
  FROM r LEFT JOIN device d ON d.id = r.device_id
), ins AS (
  INSERT INTO event (id, time, device_id, kind, detail)
  SELECT id::uuid, time, device_id, kind, detail::jsonb FROM j
  WHERE device_id IS NULL OR known_device IS NOT NULL
  ON CONFLICT (id, time) DO NOTHING
  RETURNING 1
)
SELECT (SELECT count(*) FROM ins), (SELECT count(*) FROM j WHERE device_id IS NOT NULL AND known_device IS NULL)`

const insertAggregatesSQL = `
WITH r AS (
  SELECT * FROM unnest($1::timestamptz[], $2::text[], $3::text[], $4::float8[], $5::float8[],
                       $6::float8[], $7::int[], $8::int[], $9::smallint[])
    AS r(bucket, device_id, key, avg, min, max, n_good, n_total, quality)
), j AS (
  SELECT r.bucket, t.id AS tag_id, r.avg, r.min, r.max, r.n_good, r.n_total, r.quality
  FROM r LEFT JOIN tag t ON t.device_id = r.device_id AND t.key = r.key
), ins AS (
  INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
  SELECT bucket, tag_id, avg, min, max, n_good, n_total, quality FROM j WHERE tag_id IS NOT NULL
  ON CONFLICT (tag_id, bucket) DO NOTHING
  RETURNING 1
)
SELECT (SELECT count(*) FROM ins), (SELECT count(*) FROM j WHERE tag_id IS NULL)`

// Write inserts the batch in ONE transaction using four unnest statements
// (samples, counter readings, events, 1-minute aggregates). Rows that already exist are skipped
// (ON CONFLICT DO NOTHING), so replays are idempotent. Sample and counter rows
// are matched to tags by (device_id, key); rows with no tag row are skipped
// and counted in WriteResult.UnknownTags.
//
// path labels ems_rows_written_total (PathLive or PathBackfill; empty means
// live). Metrics are updated only after the commit succeeded; on any failure
// the transaction is rolled back and ems_db_write_errors_total is incremented.
// A batch holding a sample or counter row with a non-persistable quality
// (stale or unknown) is rejected before any database work.
func (s *Store) Write(ctx context.Context, b model.Batch, path storage.Path) (storage.WriteResult, error) {
	if path == "" {
		path = storage.PathLive
	}
	if err := validateBatch(b); err != nil {
		return storage.WriteResult{}, err
	}
	res, err := s.write(ctx, b)
	if err != nil {
		metrics.DBWriteErrors.Inc()
		return storage.WriteResult{}, s.scrub(err)
	}
	// The readings are committed: a failure here is logged, never returned (the batch must not be retried for it).
	if err := s.markLastGood(ctx, b.Aggregates, path == storage.PathLive); err != nil {
		slog.Warn("readings are stored; only the 'last seen' time is not updated; if the table is missing, apply migration 0026",
			"error", err)
	}
	metrics.RowsWritten.WithLabelValues(metrics.TableSample, string(path)).Add(float64(res.Samples))
	metrics.RowsWritten.WithLabelValues(metrics.TableCounter, string(path)).Add(float64(res.Counters))
	metrics.RowsWritten.WithLabelValues(metrics.TableEvent, string(path)).Add(float64(res.Events))
	metrics.RowsWritten.WithLabelValues(metrics.TableAggregate, string(path)).Add(float64(res.Aggregates))
	return res, nil
}

func (s *Store) write(ctx context.Context, b model.Batch) (storage.WriteResult, error) {
	var res storage.WriteResult
	if b.Len() == 0 {
		return res, nil
	}
	ev, err := buildEventArrays(b.Events)
	if err != nil {
		return res, fmt.Errorf("store: write: %w", err)
	}
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return res, fmt.Errorf("store: write: begin: %w", err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	if len(b.Samples) > 0 {
		a := buildSampleArrays(b.Samples)
		var ins, unk int64
		if err := tx.QueryRow(ctx, insertSamplesSQL, a.times, a.devices, a.keys, a.values, a.quality).Scan(&ins, &unk); err != nil {
			return storage.WriteResult{}, fmt.Errorf("store: write samples: %w", err)
		}
		res.Samples, res.UnknownTags = ins, res.UnknownTags+int(unk)
	}
	if len(b.Counters) > 0 {
		a := buildCounterArrays(b.Counters)
		var ins, unk, held int64
		if err := tx.QueryRow(ctx, insertCountersSQL, a.times, a.devices, a.keys, a.values, a.quality).Scan(&ins, &unk, &held); err != nil {
			return storage.WriteResult{}, fmt.Errorf("store: write counters: %w", err)
		}
		res.Counters, res.UnknownTags, res.Held = ins, res.UnknownTags+int(unk), int(held)
	}
	if len(b.Events) > 0 {
		var ins, unk int64
		if err := tx.QueryRow(ctx, insertEventsSQL, ev.ids, ev.times, ev.devices, ev.kinds, ev.details).Scan(&ins, &unk); err != nil {
			return storage.WriteResult{}, fmt.Errorf("store: write events: %w", err)
		}
		res.Events, res.UnknownEventDevices = ins, int(unk)
	}
	if len(b.Aggregates) > 0 {
		a := buildAggregateArrays(b.Aggregates)
		var ins, unk int64
		if err := tx.QueryRow(ctx, insertAggregatesSQL, a.buckets, a.devices, a.keys, a.avg, a.min, a.max,
			a.nGood, a.nTotal, a.quality).Scan(&ins, &unk); err != nil {
			return storage.WriteResult{}, fmt.Errorf("store: write aggregates: %w", err)
		}
		res.Aggregates, res.UnknownTags = ins, res.UnknownTags+int(unk)
	}
	if err := tx.Commit(ctx); err != nil {
		return storage.WriteResult{}, fmt.Errorf("store: write commit: %w", err)
	}
	return res, nil
}

// validateBatch rejects rows whose quality must never be persisted (stale or
// unknown values), matching the database CHECK (quality IN (0,2,3,4)).
func validateBatch(b model.Batch) error {
	for i, s := range b.Samples {
		if !s.Quality.Persistable() {
			return fmt.Errorf("%w: sample %d (%s/%s) has non-persistable quality %s", storage.ErrInvalidBatch, i, s.DeviceID, s.TagKey, s.Quality)
		}
	}
	for i, c := range b.Counters {
		if !c.Quality.Persistable() {
			return fmt.Errorf("%w: counter reading %d (%s/%s) has non-persistable quality %s", storage.ErrInvalidBatch, i, c.DeviceID, c.TagKey, c.Quality)
		}
	}
	for i, a := range b.Aggregates {
		if err := a.Valid(); err != nil {
			return fmt.Errorf("%w: aggregate %d: %w", storage.ErrInvalidBatch, i, err)
		}
	}
	return nil
}
