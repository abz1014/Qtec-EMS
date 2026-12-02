package pg_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

func aggBatch(bucket time.Time, dev string) model.Batch {
	return model.Batch{Aggregates: []model.Aggregate{
		{Bucket: bucket, DeviceID: dev, TagKey: "p_total", Avg: f64(5), Min: f64(4), Max: f64(6), NGood: 10, NTotal: 12, Quality: model.QualityGood},
		{Bucket: bucket, DeviceID: dev, TagKey: "freq", NGood: 0, NTotal: 3, Quality: model.QualityCommFail},
	}}
}

func TestWriteAggregatesIdempotent(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	if err := s.Sync(ctx, spec("mtr-10")); err != nil {
		t.Fatal(err)
	}
	bucket := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	b := aggBatch(bucket, "mtr-10")
	r1, err := s.Write(ctx, b, storage.PathLive)
	if err != nil || r1.Aggregates != 2 || r1.Inserted() != 2 {
		t.Fatalf("first write: %+v, %v", r1, err)
	}
	r2, err := s.Write(ctx, b, storage.PathLive)
	if err != nil || r2.Aggregates != 0 || r2.Inserted() != 0 {
		t.Fatalf("second write: %+v, %v", r2, err)
	}
	if n := count(t, conn, `SELECT count(*) FROM sample_1m`); n != 2 {
		t.Fatalf("rows = %d, want 2", n)
	}
	// n_good = 0 row: NULL avg/min/max, quality 2 (comm_fail).
	if n := count(t, conn, `SELECT count(*) FROM sample_1m m JOIN tag t ON t.id = m.tag_id
		WHERE t.key = 'freq' AND m.avg IS NULL AND m.min IS NULL AND m.max IS NULL
		AND m.n_good = 0 AND m.n_total = 3 AND m.quality = 2`); n != 1 {
		t.Fatal("n_good=0 row not stored as expected")
	}
	if n := count(t, conn, `SELECT count(*) FROM sample_1m m JOIN tag t ON t.id = m.tag_id
		WHERE t.key = 'p_total' AND m.avg = 5 AND m.min = 4 AND m.max = 6
		AND m.n_good = 10 AND m.n_total = 12 AND m.quality = 0 AND m.bucket = $1`, bucket); n != 1 {
		t.Fatal("good row not stored as expected")
	}
}

func TestWriteAggregatesUnknownTag(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	if err := s.Sync(ctx, spec("mtr-10")); err != nil {
		t.Fatal(err)
	}
	b := aggBatch(time.Date(2026, 12, 1, 10, 1, 0, 0, time.UTC), "mtr-10")
	b.Aggregates = append(b.Aggregates, model.Aggregate{
		Bucket: b.Aggregates[0].Bucket, DeviceID: "ghost", TagKey: "p_total",
		Avg: f64(1), Min: f64(1), Max: f64(1), NGood: 1, NTotal: 1, Quality: model.QualityGood,
	})
	r, err := s.Write(ctx, b, storage.PathLive)
	if err != nil || r.Aggregates != 2 || r.UnknownTags != 1 {
		t.Fatalf("result %+v, %v", r, err)
	}
	if n := count(t, conn, `SELECT count(*) FROM sample_1m`); n != 2 {
		t.Fatalf("rows = %d, want 2", n)
	}
}

func TestWriteInvalidAggregate(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	if err := s.Sync(ctx, spec("mtr-10")); err != nil {
		t.Fatal(err)
	}
	bucket := time.Date(2026, 12, 1, 10, 2, 0, 0, time.UTC)
	b := aggBatch(bucket, "mtr-10")
	b.Samples = []model.Sample{{Time: bucket, DeviceID: "mtr-10", TagKey: "freq", Value: f64(50)}}
	b.Aggregates[0].NGood = 20 // > n_total
	_, err := s.Write(ctx, b, storage.PathLive)
	if !errors.Is(err, storage.ErrInvalidBatch) {
		t.Fatalf("err = %v, want ErrInvalidBatch", err)
	}
	if n := count(t, conn, `SELECT (SELECT count(*) FROM sample_1m) + (SELECT count(*) FROM sample)`); n != 0 {
		t.Fatalf("%d rows written despite invalid batch", n)
	}
}

func TestWriteMixedBatchWithAggregates(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	if err := s.Sync(ctx, spec("mtr-10")); err != nil {
		t.Fatal(err)
	}
	base := time.Date(2026, 12, 1, 10, 3, 0, 0, time.UTC)
	b := testBatch(base, "mtr-10")
	b.Aggregates = aggBatch(base, "mtr-10").Aggregates
	r, err := s.Write(ctx, b, storage.PathBackfill)
	if err != nil {
		t.Fatal(err)
	}
	if r.Samples != 2 || r.Counters != 2 || r.Events != 2 || r.Aggregates != 2 || r.UnknownTags != 0 {
		t.Fatalf("result %+v", r)
	}
	for tbl, want := range map[string]int{"sample": 2, "counter_reading": 2, "event": 2, "sample_1m": 2} {
		if n := count(t, conn, `SELECT count(*) FROM `+tbl); n != want {
			t.Fatalf("%s rows = %d, want %d", tbl, n, want)
		}
	}
}

func TestPgtestPausesJobs(t *testing.T) {
	dsn := pgtest.New(t)
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close(ctx) }()
	if n := count(t, conn, `SELECT count(*) FROM timescaledb_information.jobs WHERE job_id >= 1000`); n == 0 {
		t.Fatal("no jobs found; test would be vacuous")
	}
	if n := count(t, conn, `SELECT count(*) FROM timescaledb_information.jobs WHERE job_id >= 1000 AND scheduled`); n != 0 {
		t.Fatalf("%d jobs still scheduled", n)
	}
}

func TestPgtestNewWithJobsKeepsJobs(t *testing.T) {
	dsn := pgtest.NewWithJobs(t)
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close(ctx) }()
	if n := count(t, conn, `SELECT count(*) FROM timescaledb_information.jobs WHERE job_id >= 1000 AND scheduled`); n == 0 {
		t.Fatal("jobs were paused by NewWithJobs")
	}
}
