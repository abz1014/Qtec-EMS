package pg

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
)

func TestBuildArrays(t *testing.T) {
	v, c := 1.5, int64(1234567)
	dev := "mtr-10"
	ts := time.Date(2026, 12, 1, 10, 0, 0, 5_000_000, time.FixedZone("x", 5*3600))
	b := model.Batch{
		Samples:  []model.Sample{{Time: ts, DeviceID: dev, TagKey: "p_total", Value: &v}, {Time: ts, DeviceID: dev, TagKey: "freq", Quality: model.Quality(2)}},
		Counters: []model.CounterReading{{Time: ts, DeviceID: dev, TagKey: "e_act_del", Value: &c}, {Time: ts, DeviceID: dev, TagKey: "e_act_rec", Quality: model.Quality(2)}},
		Events:   []model.Event{model.NewEvent("service_start", nil, nil), model.NewEvent("comm_fail", &dev, map[string]any{"reason": "timeout"})},
	}
	sa := buildSampleArrays(b.Samples)
	if len(sa.times) != 2 || sa.values[0] == nil || sa.values[1] != nil || sa.quality[1] != 2 {
		t.Fatalf("sample arrays: %+v", sa)
	}
	if sa.times[0].Location() != time.UTC {
		t.Error("sample time not UTC")
	}
	ca := buildCounterArrays(b.Counters)
	if *ca.values[0] != c || ca.values[1] != nil {
		t.Fatalf("counter arrays: %+v", ca)
	}
	ea, err := buildEventArrays(b.Events)
	if err != nil {
		t.Fatal(err)
	}
	if ea.devices[0] != nil || *ea.devices[1] != dev {
		t.Fatalf("event devices: %v", ea.devices)
	}
	if ea.details[0] != "{}" || ea.details[1] != `{"reason":"timeout"}` {
		t.Fatalf("event details: %v", ea.details)
	}
	if len(ea.ids[0]) != 36 {
		t.Fatalf("event id %q", ea.ids[0])
	}
}

func TestPasswordNeverLeaks(t *testing.T) {
	const pw = "S3cr3t-pw-do-not-log"
	db := config.Database{
		Host: "127.0.0.1", Port: 1, Name: "ems", User: "ems", SSLMode: "disable",
		ConnectTimeout: 500 * time.Millisecond,
	}
	ctx := context.Background()
	s, err := New(ctx, db, pw)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	var all []string
	all = append(all, fmt.Sprintf("%v|%+v|%#v|%s", s, s, s, s))
	pctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	if err := s.Ping(pctx); err == nil {
		t.Fatal("ping to closed port succeeded")
	} else {
		all = append(all, err.Error(), fmt.Sprintf("%v %+v", err, err))
	}
	if _, err := s.Write(pctx, model.Batch{Events: []model.Event{model.NewEvent("x", nil, nil)}}, storage.PathLive); err == nil {
		t.Fatal("write to closed port succeeded")
	} else {
		all = append(all, err.Error())
	}
	if err := s.Sync(pctx, storage.SyncSpec{Site: storage.SiteSpec{ID: "s"}}); err == nil {
		t.Fatal("sync to closed port succeeded")
	} else {
		all = append(all, err.Error())
	}
	for _, s := range all {
		if strings.Contains(s, pw) {
			t.Errorf("password leaked in %q", s)
		}
	}
}

func TestScrub(t *testing.T) {
	err := scrub(fmt.Errorf("dial failed for password=abc123 host"), "abc123")
	if strings.Contains(err.Error(), "abc123") || !strings.Contains(err.Error(), "***") {
		t.Fatalf("not scrubbed: %v", err)
	}
	if scrub(nil, "x") != nil {
		t.Fatal("nil error changed")
	}
}

func TestKeywordDSNHasNoPassword(t *testing.T) {
	got := keywordDSN(config.Database{Host: "h", Port: 5432, Name: "d", User: "u", SSLMode: "disable"})
	if strings.Contains(strings.ToLower(got), "password") {
		t.Fatalf("dsn %q mentions password", got)
	}
}

func TestValidateBatchQuality(t *testing.T) {
	v := 1.0
	ok := model.Batch{Samples: []model.Sample{{DeviceID: "d", TagKey: "k", Value: &v, Quality: model.QualityGood}}}
	if err := validateBatch(ok); err != nil {
		t.Fatal(err)
	}
	for _, q := range []model.Quality{model.QualityStale, model.Quality(9)} {
		if err := validateBatch(model.Batch{Samples: []model.Sample{{Quality: q}}}); err == nil {
			t.Fatalf("sample quality %v accepted", q)
		}
		if err := validateBatch(model.Batch{Counters: []model.CounterReading{{Quality: q}}}); err == nil {
			t.Fatalf("counter quality %v accepted", q)
		}
	}
	// Write rejects before touching the pool (nil Store fields are never used).
	var s Store
	if _, err := s.Write(context.Background(), model.Batch{Samples: []model.Sample{{Quality: model.QualityStale}}}, storage.PathLive); err == nil {
		t.Fatal("Write accepted stale sample")
	}
}

func TestSentinelErrors(t *testing.T) {
	err := validateBatch(model.Batch{Samples: []model.Sample{{Quality: model.QualityStale}}})
	if !errors.Is(err, storage.ErrInvalidBatch) {
		t.Fatalf("sample: %v is not storage.ErrInvalidBatch", err)
	}
	err = validateBatch(model.Batch{Counters: []model.CounterReading{{Quality: model.QualityStale}}})
	if !errors.Is(err, storage.ErrInvalidBatch) {
		t.Fatalf("counter: %v is not storage.ErrInvalidBatch", err)
	}
	_, err = buildEventArrays([]model.Event{{Detail: map[string]any{"bad": make(chan int)}}})
	if !errors.Is(err, storage.ErrInvalidEventDetail) {
		t.Fatalf("event: %v is not storage.ErrInvalidEventDetail", err)
	}
	if errors.Is(err, storage.ErrInvalidBatch) {
		t.Fatal("event error must not match storage.ErrInvalidBatch")
	}
}

func TestValidateBatchAggregate(t *testing.T) {
	b := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	ok := model.Aggregate{Bucket: b, DeviceID: "d", TagKey: "k", NGood: 0, NTotal: 1, Quality: model.QualityCommFail}
	if err := validateBatch(model.Batch{Aggregates: []model.Aggregate{ok}}); err != nil {
		t.Fatal(err)
	}
	bad := ok
	bad.NGood = 5
	err := validateBatch(model.Batch{Aggregates: []model.Aggregate{ok, bad}})
	if !errors.Is(err, storage.ErrInvalidBatch) {
		t.Fatalf("err = %v, want storage.ErrInvalidBatch", err)
	}
}
