package pg_test

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage/pg"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

// newStore creates a throwaway database, a Store on it and a raw connection.
// It skips when EMS_TEST_DSN is unset.
func newStore(t *testing.T) (*pg.Store, *pgx.Conn) {
	t.Helper()
	dsn := pgtest.New(t)
	cc, err := pgx.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	s, err := pg.New(ctx, config.Database{
		Host: cc.Host, Port: int(cc.Port), Name: cc.Database, User: cc.User,
		SSLMode: "disable", ConnectTimeout: 5 * time.Second,
	}, cc.Password)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close(context.Background()) })
	return s, conn
}

func spec(devs ...string) storage.SyncSpec {
	sp := storage.SyncSpec{Site: storage.SiteSpec{ID: "site1", Name: "Site 1", Timezone: "Asia/Karachi"}}
	for i, id := range devs {
		sp.Devices = append(sp.Devices, storage.DeviceSpec{
			ID: id, Name: id, Template: "pm5500", UnitID: 10 + i, Connection: "gw", Enabled: true,
			Meta: map[string]any{"loc": "x"},
			Tags: []storage.TagSpec{
				{Key: "p_total", Unit: "kW", Meta: map[string]any{"register": 3060}},
				{Key: "freq", Unit: "Hz"},
				{Key: "e_act_del", Unit: "Wh", IsCounter: true},
			},
		})
	}
	return sp
}

func count(t *testing.T, conn *pgx.Conn, q string, args ...any) int {
	t.Helper()
	var n int
	if err := conn.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		t.Fatalf("%s: %v", q, err)
	}
	return n
}

func f64(v float64) *float64 { return &v }
func i64(v int64) *int64     { return &v }

func testBatch(base time.Time, dev string) model.Batch {
	e1 := model.NewEvent(model.EventServiceStart, nil, nil)
	e2 := model.NewEvent(model.EventCommFail, &dev, map[string]any{"reason": "timeout"})
	return model.Batch{
		Samples: []model.Sample{
			{Time: base, DeviceID: dev, TagKey: "p_total", Value: f64(6.5)},
			{Time: base, DeviceID: dev, TagKey: "freq", Value: f64(50)},
		},
		Counters: []model.CounterReading{
			{Time: base, DeviceID: dev, TagKey: "e_act_del", Value: i64(1234567)},
			{Time: base.Add(time.Second), DeviceID: dev, TagKey: "e_act_del", Quality: model.Quality(2)},
		},
		Events: []model.Event{e1, e2},
	}
}

func TestSyncAndDisable(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	if err := s.Ping(ctx); err != nil {
		t.Fatal(err)
	}
	if err := s.Sync(ctx, spec("mtr-10", "mtr-11")); err != nil {
		t.Fatal(err)
	}
	if err := s.Sync(ctx, spec("mtr-10", "mtr-11")); err != nil { // idempotent
		t.Fatal(err)
	}
	if n := count(t, conn, `SELECT count(*) FROM tag`); n != 6 {
		t.Fatalf("tags = %d, want 6", n)
	}
	if n := count(t, conn, `SELECT count(*) FROM device WHERE enabled`); n != 2 {
		t.Fatalf("enabled = %d", n)
	}
	// mtr-11 removed from spec: disabled, not deleted, tags kept.
	changed := spec("mtr-10")
	changed.Devices[0].Tags[0].Unit = "MW"
	if err := s.Sync(ctx, changed); err != nil {
		t.Fatal(err)
	}
	if n := count(t, conn, `SELECT count(*) FROM device WHERE id='mtr-11' AND NOT enabled`); n != 1 {
		t.Fatal("mtr-11 not disabled")
	}
	if n := count(t, conn, `SELECT count(*) FROM tag WHERE device_id='mtr-11'`); n != 3 {
		t.Fatal("mtr-11 tags deleted")
	}
	if n := count(t, conn, `SELECT count(*) FROM tag WHERE device_id='mtr-10' AND key='p_total' AND unit='MW'`); n != 1 {
		t.Fatal("tag unit not updated")
	}
	if n := count(t, conn, `SELECT count(*) FROM tag WHERE meta ? 'register'`); n < 2 {
		t.Fatal("tag meta not stored")
	}
	// Re-adding re-enables.
	if err := s.Sync(ctx, spec("mtr-10", "mtr-11")); err != nil {
		t.Fatal(err)
	}
	if n := count(t, conn, `SELECT count(*) FROM device WHERE enabled`); n != 2 {
		t.Fatal("mtr-11 not re-enabled")
	}
}

func TestSyncFromRealConfig(t *testing.T) {
	s, conn := newStore(t)
	cfg, err := config.Load("../../../config/site.dev.yaml")
	if err != nil {
		t.Fatal(err)
	}
	reg, err := registry.Build(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Sync(context.Background(), storage.SpecFromRegistry(cfg, reg)); err != nil {
		t.Fatal(err)
	}
	// Expected rows = per meter (template tags + derived lead tags), derived from
	// the loaded templates so a template change does not need a magic number here.
	// schneider_pm5500 is 43 tags + 1 lead tag = 44 (was 35 before the M1 THD and
	// kVAh registers: +3 apparent energy, +6 THD); 4 meters in site.dev.yaml.
	want := 0
	for _, d := range cfg.Devices {
		want += len(reg.AllTags(d.ID))
	}
	if want != 4*44 {
		t.Fatalf("registry tags = %d, want %d (4 meters x 44)", want, 4*44)
	}
	if n := count(t, conn, `SELECT count(*) FROM tag`); n != want {
		t.Fatalf("tags = %d, want %d", n, want)
	}
}

func TestWriteIdempotentAndNulls(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	if err := s.Sync(ctx, spec("mtr-10")); err != nil {
		t.Fatal(err)
	}
	base := model.Now()
	b := testBatch(base, "mtr-10")

	r1, err := s.Write(ctx, b, storage.PathLive)
	if err != nil {
		t.Fatal(err)
	}
	if r1.Samples != 2 || r1.Counters != 2 || r1.Events != 2 || r1.UnknownTags != 0 {
		t.Fatalf("first write %+v", r1)
	}
	r2, err := s.Write(ctx, b, storage.PathBackfill)
	if err != nil {
		t.Fatal(err)
	}
	if r2.Inserted() != 0 {
		t.Fatalf("second write inserted %+v", r2)
	}
	if n := count(t, conn, `SELECT count(*) FROM sample`); n != 2 {
		t.Fatalf("samples %d", n)
	}
	if n := count(t, conn, `SELECT count(*) FROM counter_reading`); n != 2 {
		t.Fatalf("counters %d", n)
	}
	if n := count(t, conn, `SELECT count(*) FROM event`); n != 2 {
		t.Fatalf("events %d", n)
	}
	// NULL counter with comm_fail stored.
	if n := count(t, conn, `SELECT count(*) FROM counter_reading WHERE value IS NULL AND quality = 2`); n != 1 {
		t.Fatal("comm_fail counter row missing")
	}
	// Exact int64 round-trip through numeric.
	var v int64
	if err := conn.QueryRow(ctx, `SELECT value::bigint FROM counter_reading WHERE value IS NOT NULL`).Scan(&v); err != nil || v != 1234567 {
		t.Fatalf("counter value %d err %v", v, err)
	}
	// Event without device has NULL device_id; detail is jsonb.
	if n := count(t, conn, `SELECT count(*) FROM event WHERE device_id IS NULL AND kind='service_start'`); n != 1 {
		t.Fatal("service event device_id not NULL")
	}
	if n := count(t, conn, `SELECT count(*) FROM event WHERE detail->>'reason' = 'timeout'`); n != 1 {
		t.Fatal("event detail not stored")
	}
}

func TestWriteBigCounterExact(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	if err := s.Sync(ctx, spec("mtr-10")); err != nil {
		t.Fatal(err)
	}
	const big = int64(9223372036854775807)
	_, err := s.Write(ctx, model.Batch{Counters: []model.CounterReading{
		{Time: model.Now(), DeviceID: "mtr-10", TagKey: "e_act_del", Value: i64(big)},
	}}, storage.PathLive)
	if err != nil {
		t.Fatal(err)
	}
	var got int64
	if err := conn.QueryRow(ctx, `SELECT value::bigint FROM counter_reading`).Scan(&got); err != nil || got != big {
		t.Fatalf("got %d err %v", got, err)
	}
}

func TestWriteUnknownTags(t *testing.T) {
	s, conn := newStore(t)
	ctx := context.Background()
	if err := s.Sync(ctx, spec("mtr-10")); err != nil {
		t.Fatal(err)
	}
	base := model.Now()
	ghost := "ghost"
	b := model.Batch{
		Samples: []model.Sample{
			{Time: base, DeviceID: "mtr-10", TagKey: "p_total", Value: f64(1)},
			{Time: base, DeviceID: "mtr-10", TagKey: "no_such_tag", Value: f64(2)},
			{Time: base, DeviceID: "no-such-dev", TagKey: "p_total", Value: f64(3)},
		},
		Counters: []model.CounterReading{
			{Time: base, DeviceID: "mtr-10", TagKey: "nope", Value: i64(1)},
		},
		Events: []model.Event{
			model.NewEvent("x", nil, nil),
			model.NewEvent("y", &ghost, nil),
		},
	}
	r, err := s.Write(ctx, b, storage.PathLive)
	if err != nil {
		t.Fatal(err)
	}
	if r.Samples != 1 || r.Counters != 0 || r.UnknownTags != 3 || r.Events != 1 || r.UnknownEventDevices != 1 {
		t.Fatalf("result %+v", r)
	}
	if n := count(t, conn, `SELECT count(*) FROM sample`); n != 1 {
		t.Fatalf("samples %d", n)
	}
}

func TestLatestCounters(t *testing.T) {
	s, _ := newStore(t)
	ctx := context.Background()
	if err := s.Sync(ctx, spec("mtr-10", "mtr-11")); err != nil {
		t.Fatal(err)
	}
	t0 := model.Now().Add(-time.Hour)
	mk := func(dev string, off time.Duration, v *int64, q model.Quality) model.CounterReading {
		return model.CounterReading{Time: t0.Add(off), DeviceID: dev, TagKey: "e_act_del", Value: v, Quality: q}
	}
	_, err := s.Write(ctx, model.Batch{Counters: []model.CounterReading{
		mk("mtr-10", 0, i64(100), 0),
		mk("mtr-10", time.Minute, i64(250), 0),
		mk("mtr-10", 2*time.Minute, nil, 2), // newest but comm_fail: ignored
		mk("mtr-10", 3*time.Minute, i64(999), 3),
		// mtr-11 has only bad rows: absent from result.
		mk("mtr-11", 0, nil, 2),
	}}, storage.PathLive)
	if err != nil {
		t.Fatal(err)
	}
	got, err := s.LatestCounters(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[quality.Key{Device: "mtr-10", Tag: "e_act_del"}] != 250 {
		t.Fatalf("latest counters = %v", got)
	}
}

func TestWrite10kRowsFast(t *testing.T) {
	s, _ := newStore(t)
	ctx := context.Background()
	if err := s.Sync(ctx, spec("mtr-10")); err != nil {
		t.Fatal(err)
	}
	base := model.Now().Add(-24 * time.Hour)
	var b model.Batch
	for i := 0; i < 5000; i++ {
		ts := base.Add(time.Duration(i) * time.Second)
		b.Samples = append(b.Samples, model.Sample{Time: ts, DeviceID: "mtr-10", TagKey: "p_total", Value: f64(float64(i))})
		b.Counters = append(b.Counters, model.CounterReading{Time: ts, DeviceID: "mtr-10", TagKey: "e_act_del", Value: i64(int64(i))})
	}
	start := time.Now()
	r, err := s.Write(ctx, b, storage.PathBackfill)
	d := time.Since(start)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("wrote 10000 rows in %v", d)
	if r.Samples != 5000 || r.Counters != 5000 {
		t.Fatalf("result %+v", r)
	}
	if d > 2*time.Second {
		t.Fatalf("10k rows took %v, want < 2s", d)
	}
}
