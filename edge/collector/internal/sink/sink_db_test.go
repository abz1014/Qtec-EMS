package sink

import (
	"context"
	"net"
	"strconv"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/buffer"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
	_ "github.com/abz1014/Qtec-EMS/edge/collector/internal/storage/backends"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
	"github.com/abz1014/Qtec-EMS/edge/collector/test/tcpproxy"
)

// TestOutageThroughProxyRealStoreAndBuffer cuts the database connection for a
// few seconds while counters are enqueued every 100 ms, then checks that every
// counter row reached PostgreSQL exactly once and the buffer is empty. It is
// skipped unless EMS_TEST_DSN is set (needs TimescaleDB).
func TestOutageThroughProxyRealStoreAndBuffer(t *testing.T) {
	dsn := pgtest.New(t)
	cc, err := pgx.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	proxy, err := tcpproxy.Start("127.0.0.1:0", net.JoinHostPort(cc.Host, strconv.Itoa(int(cc.Port))))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = proxy.Close() })
	paddr, pport, err := net.SplitHostPort(proxy.Addr())
	if err != nil {
		t.Fatal(err)
	}
	port, _ := strconv.Atoi(pport)

	cfg, err := config.Load("../../config/site.dev.yaml")
	if err != nil {
		t.Fatal(err)
	}
	reg, err := registry.Build(cfg)
	if err != nil {
		t.Fatal(err)
	}
	spec := storage.SpecFromRegistry(cfg, reg)
	var dev, key string
	for _, d := range reg.AllDevices() {
		for _, ti := range reg.AllTags(d.ID) {
			if ti.IsCounter && dev == "" {
				dev, key = d.ID, ti.Key
			}
		}
	}
	if dev == "" {
		t.Fatal("no counter tag in dev config")
	}

	ctx := context.Background()
	st, err := storage.Open(ctx, config.Database{
		Host: paddr, Port: port, Name: cc.Database, User: cc.User,
		SSLMode: "disable", ConnectTimeout: 2 * time.Second,
	}, cc.Password)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(st.Close)
	buf, err := buffer.Open(t.TempDir()+"/buf.db", 64<<20)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = buf.Close() })

	s := New(st, buf, Config{
		BatchSize: 50, FlushInterval: 50 * time.Millisecond, RetryInterval: 200 * time.Millisecond,
		BackfillChunk: 10, CloseTimeout: 5 * time.Second,
	}, spec, quiet())
	runCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() { s.Run(runCtx); close(done) }()
	t.Cleanup(func() { cancel(); <-done })

	enqueued := 0
	tick := func() {
		v := int64(enqueued + 1)
		s.Enqueue(model.Batch{Counters: []model.CounterReading{{Time: model.Now(), DeviceID: dev, TagKey: key, Value: &v}}})
		enqueued++
		time.Sleep(100 * time.Millisecond)
	}
	for i := 0; i < 8; i++ { // up
		tick()
	}
	waitFor(t, "db up", s.DBUp)
	proxy.SetEnabled(false)
	for i := 0; i < 40; i++ { // ~4 s outage
		tick()
	}
	if s.DBUp() && buf.Stats().Rows() == 0 {
		t.Log("warning: outage was not noticed by the sink")
	}
	proxy.SetEnabled(true)
	for i := 0; i < 10; i++ { // up again, backfill running
		tick()
	}

	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close(ctx) })
	count := func(q string) int {
		var n int
		if err := conn.QueryRow(ctx, q).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	waitFor(t, "all rows in database", func() bool {
		return s.Stats().QueueLen == 0 && buf.Stats().Rows() == 0 && count(`SELECT count(*) FROM counter_reading`) == enqueued
	})
	if err := s.Close(ctx); err != nil {
		t.Fatal(err)
	}
	if got := count(`SELECT count(*) FROM counter_reading`); got != enqueued {
		t.Fatalf("counter_reading rows = %d, enqueued %d", got, enqueued)
	}
	if got := count(`SELECT count(*) FROM (SELECT DISTINCT tag_id, time FROM counter_reading) x`); got != enqueued {
		t.Fatalf("distinct (tag,time) = %d, enqueued %d", got, enqueued)
	}
	if buf.Stats().Rows() != 0 {
		t.Fatalf("buffer not empty: %+v", buf.Stats())
	}
	if s.Stats().WrittenBackfill == 0 {
		t.Fatal("expected a backfill to have happened")
	}
}

// TestAggregateOutageThroughProxyRealStoreAndBuffer is the aggregate variant of
// the outage test: 1-minute aggregates (plus counters, so mixed chunks are
// exercised) are enqueued while the database connection is cut. After the
// drain sample_1m must hold every aggregate exactly once. The documented
// invariant DB <= enqueued <= DB + rows left in the buffer is checked after
// Close as well.
func TestAggregateOutageThroughProxyRealStoreAndBuffer(t *testing.T) {
	dsn := pgtest.New(t)
	cc, err := pgx.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	proxy, err := tcpproxy.Start("127.0.0.1:0", net.JoinHostPort(cc.Host, strconv.Itoa(int(cc.Port))))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = proxy.Close() })
	paddr, pport, err := net.SplitHostPort(proxy.Addr())
	if err != nil {
		t.Fatal(err)
	}
	port, _ := strconv.Atoi(pport)

	cfg, err := config.Load("../../config/site.dev.yaml")
	if err != nil {
		t.Fatal(err)
	}
	reg, err := registry.Build(cfg)
	if err != nil {
		t.Fatal(err)
	}
	spec := storage.SpecFromRegistry(cfg, reg)
	var adev, akey, cdev, ckey string
	for _, d := range reg.AllDevices() {
		for _, ti := range reg.AllTags(d.ID) {
			if ti.IsCounter && cdev == "" {
				cdev, ckey = d.ID, ti.Key
			}
			if !ti.IsCounter && !ti.Derived && adev == "" {
				adev, akey = d.ID, ti.Key
			}
		}
	}
	if adev == "" || cdev == "" {
		t.Fatal("no analog/counter tag in dev config")
	}

	ctx := context.Background()
	st, err := storage.Open(ctx, config.Database{
		Host: paddr, Port: port, Name: cc.Database, User: cc.User,
		SSLMode: "disable", ConnectTimeout: 2 * time.Second,
	}, cc.Password)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(st.Close)
	buf, err := buffer.Open(t.TempDir()+"/buf.db", 64<<20)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = buf.Close() })

	s := New(st, buf, Config{
		BatchSize: 50, FlushInterval: 50 * time.Millisecond, RetryInterval: 200 * time.Millisecond,
		BackfillChunk: 10, CloseTimeout: 5 * time.Second,
	}, spec, quiet())
	runCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() { s.Run(runCtx); close(done) }()
	t.Cleanup(func() { cancel(); <-done })

	top := time.Now().UTC().Truncate(time.Minute)
	enqueued, ctrs := 0, 0
	tick := func() {
		v := float64(enqueued) + 0.5
		lo, hi := v-1, v+1
		c := int64(ctrs + 1)
		s.Enqueue(model.Batch{
			Aggregates: []model.Aggregate{{
				Bucket: top.Add(-time.Duration(enqueued) * time.Minute), DeviceID: adev, TagKey: akey,
				Avg: &v, Min: &lo, Max: &hi, NGood: 4, NTotal: 5, Quality: model.QualityGood,
			}},
			Counters: []model.CounterReading{{Time: model.Now(), DeviceID: cdev, TagKey: ckey, Value: &c}},
		})
		enqueued++
		ctrs++
		time.Sleep(100 * time.Millisecond)
	}
	for i := 0; i < 8; i++ { // up
		tick()
	}
	waitFor(t, "db up", s.DBUp)
	proxy.SetEnabled(false)
	for i := 0; i < 40; i++ { // ~4 s outage
		tick()
	}
	proxy.SetEnabled(true)
	for i := 0; i < 10; i++ { // up again, backfill running
		tick()
	}

	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close(ctx) })
	count := func(q string) int {
		var n int
		if err := conn.QueryRow(ctx, q).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	waitFor(t, "all aggregates in database", func() bool {
		return s.Stats().QueueLen == 0 && buf.Stats().Rows() == 0 && count(`SELECT count(*) FROM sample_1m`) == enqueued
	})
	if err := s.Close(ctx); err != nil {
		t.Fatal(err)
	}
	left := buf.Stats().Aggregates
	got := count(`SELECT count(*) FROM sample_1m`)
	if got > enqueued || enqueued > got+left {
		t.Fatalf("invariant violated: db %d, enqueued %d, left in buffer %d", got, enqueued, left)
	}
	if got != enqueued || left != 0 {
		t.Fatalf("sample_1m rows = %d, enqueued %d, left in buffer %d", got, enqueued, left)
	}
	if d := count(`SELECT count(*) FROM (SELECT DISTINCT tag_id, bucket FROM sample_1m) x`); d != enqueued {
		t.Fatalf("distinct (tag,bucket) = %d, enqueued %d", d, enqueued)
	}
	if n := count(`SELECT count(*) FROM counter_reading`); n != ctrs {
		t.Fatalf("counter_reading rows = %d, enqueued %d", n, ctrs)
	}
	stt := s.Stats()
	if stt.WrittenBackfill == 0 || stt.BufferedAggregates == 0 {
		t.Fatalf("expected an outage with backfill: %+v", stt)
	}
}
