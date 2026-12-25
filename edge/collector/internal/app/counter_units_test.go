package app

import (
	"bytes"
	"context"
	"database/sql"
	"log/slog"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	_ "modernc.org/sqlite" // database/sql driver "sqlite"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/buffer"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/live"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
)

// kwhConfig is the dev config with the PM5500 import counter read as kWh.
func kwhConfig(t *testing.T) *config.Config {
	t.Helper()
	sim := startSim(t)
	cfg := testConfig(t, sim)
	tpl := *cfg.Templates["schneider_pm5500"]
	tpl.Tags = append([]config.Tag(nil), tpl.Tags...)
	for i := range tpl.Tags {
		if tpl.Tags[i].Key == "e_act_del" {
			tpl.Tags[i].Unit = "kWh"
		}
	}
	cfg.Templates = map[string]*config.Template{"schneider_pm5500": &tpl}
	t.Setenv(pwEnvVar, "")
	return cfg
}

// Starting on a buffer file left by a collector without the conversion
// converts its counter rows.
func TestStartConvertsOldBuffer(t *testing.T) {
	cfg := kwhConfig(t)
	dev := cfg.Devices[0].ID
	db, err := sql.Open("sqlite", cfg.Buffer.Path)
	require.NoError(t, err)
	for _, q := range []string{
		`CREATE TABLE rows(id INTEGER PRIMARY KEY AUTOINCREMENT, kind INTEGER NOT NULL, time_ms INTEGER NOT NULL,
			device_id TEXT, tag_key TEXT, fval REAL, ival INTEGER, quality INTEGER, event_id TEXT, event_kind TEXT,
			detail TEXT, fmin REAL, fmax REAL, n_good INTEGER, n_total INTEGER)`,
		`PRAGMA user_version=1`,
		`INSERT INTO rows(kind,time_ms,device_id,tag_key,ival,quality) VALUES(1,1000,'` + dev + `','e_act_del',12345,0)`,
	} {
		_, err := db.Exec(q)
		require.NoError(t, err, q)
	}
	require.NoError(t, db.Close())

	a, err := New(cfg, Options{SkipHealth: true})
	require.NoError(t, err)
	a.closeResources()

	buf, err := buffer.Open(cfg.Buffer.Path, 1<<30)
	require.NoError(t, err)
	defer func() { require.NoError(t, buf.Close()) }()
	batch, _, err := buf.Peek(context.Background(), 10)
	require.NoError(t, err)
	require.Len(t, batch.Counters, 1)
	assert.Equal(t, int64(12345000), *batch.Counters[0].Value)
}

type fakeChanged struct {
	storage.Backend
	changed chan map[quality.Key]bool
}

func (f fakeChanged) ChangedCounters(context.Context, storage.SyncSpec) (map[quality.Key]bool, error) {
	return <-f.changed, nil
}

func (f fakeChanged) LatestCounters(context.Context) (map[quality.Key]int64, error) {
	return map[quality.Key]int64{{Device: "d", Tag: "held"}: 100, {Device: "d", Tag: "ok"}: 100}, nil
}

// A converted counter is not published before the database has confirmed its
// unit, is withheld while held, and comes back when released.
func TestHeldCounterIsNotPublishedOrSeeded(t *testing.T) {
	cfg := kwhConfig(t)
	a, err := New(cfg, Options{SkipHealth: true})
	require.NoError(t, err)
	defer a.closeResources()
	reg, err := registry.Build(cfg)
	require.NoError(t, err)
	dev := reg.AllDevices()[0].ID
	v := 12345000.0
	a.cache.Set(dev, "e_act_del", live.Entry{Value: &v, Quality: model.QualityGood, Time: time.Now()})
	qualityNow := func() model.Quality {
		e, _ := a.cache.Get(dev, "e_act_del", time.Now())
		return e.Quality
	}
	assert.Equal(t, model.QualityConfigError, qualityNow(), "unconfirmed")

	// Seeding drops the changed counter, so a lower new reading is no reset.
	st := fakeChanged{changed: make(chan map[quality.Key]bool, 1)}
	a.st = st
	st.changed <- map[quality.Key]bool{{Device: "d", Tag: "held"}: true}
	a.seedCounters(context.Background())
	assert.Nil(t, a.counters.Observe("d", "held", 1, time.Now()))
	assert.NotNil(t, a.counters.Observe("d", "ok", 1, time.Now()))

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { a.runWithheld(ctx, st, time.Millisecond); close(done) }()
	st.changed <- map[quality.Key]bool{{Device: dev, Tag: "e_act_del"}: true}
	st.changed <- map[quality.Key]bool{{Device: dev, Tag: "e_act_del"}: true}
	// A send returns once the loop has taken the previous answer, not once it is applied.
	assert.Eventually(t, func() bool { return qualityNow() == model.QualityConfigError }, 5*time.Second, time.Millisecond, "held")
	st.changed <- map[quality.Key]bool{}
	assert.Eventually(t, func() bool { return qualityNow() == model.QualityGood }, 5*time.Second, time.Millisecond, "released")
	cancel()
	close(st.changed)
	<-done
	a.st = nil
}

// Run keeps asking the database, so a released counter comes back without a restart.
func TestRunReleasesHeldCounter(t *testing.T) {
	cfg := kwhConfig(t)
	a, err := New(cfg, Options{SkipHealth: true})
	require.NoError(t, err)
	dev := a.reg.AllDevices()[0].ID
	st := &releasing{key: quality.Key{Device: dev, Tag: "e_act_del"}}
	a.st = st
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- a.Run(ctx) }()
	defer func() {
		cancel()
		require.NoError(t, <-done)
	}()
	is := func(q model.Quality) func() bool {
		return func() bool {
			e, ok := a.cache.Get(dev, "e_act_del", time.Now())
			return ok && e.Quality == q
		}
	}
	require.Eventually(t, is(model.QualityConfigError), 10*time.Second, 10*time.Millisecond, "held")
	st.released.Store(true)
	assert.Eventually(t, is(model.QualityGood), 10*time.Second, 10*time.Millisecond, "released")
}

// releasing holds one counter until released is set.
type releasing struct {
	storage.Backend
	key      quality.Key
	released atomic.Bool
}

func (r *releasing) ChangedCounters(context.Context, storage.SyncSpec) (map[quality.Key]bool, error) {
	return map[quality.Key]bool{r.key: !r.released.Load()}, nil
}

func (r *releasing) LatestCounters(context.Context) (map[quality.Key]int64, error) { return nil, nil }

func (r *releasing) Close() {}

// The collector's logger reaches the database backend (the hold is reported
// there), and buffered rows that had to be dropped are reported.
func TestNewConnectsBackendLoggerAndWarnsOfDroppedRows(t *testing.T) {
	cfg := kwhConfig(t)
	dev := cfg.Devices[0].ID
	// A row made with a factor below 1 was rounded and cannot be rescaled.
	buf, err := buffer.Open(cfg.Buffer.Path, 1<<30)
	require.NoError(t, err)
	require.NoError(t, buf.Close())
	db, err := sql.Open("sqlite", cfg.Buffer.Path)
	require.NoError(t, err)
	_, err = db.Exec(`INSERT INTO rows(kind,time_ms,device_id,tag_key,ival,quality,counter_factor)
		VALUES(1,1000,?,'e_act_del',5,0,'1/10')`, dev)
	require.NoError(t, err)
	require.NoError(t, db.Close())

	backend := &logged{}
	storage.Register("unit-logger-test", func(context.Context, config.Database, string) (storage.Backend, error) {
		return backend, nil
	})
	cfg.Database.Engine = "unit-logger-test"
	t.Setenv(pwEnvVar, "x")

	var out bytes.Buffer
	log := slog.New(slog.NewTextHandler(&out, nil))
	a, err := New(cfg, Options{SkipHealth: true, Logger: log})
	require.NoError(t, err)
	a.closeResources()
	assert.Same(t, log, backend.log)
	assert.Contains(t, out.String(), "level=WARN")
	assert.Contains(t, out.String(), "dropped buffered counter rows that could not be rescaled after a scale change")
	assert.Contains(t, out.String(), "rows=1")
}

type logged struct {
	storage.Backend
	log *slog.Logger
}

func (l *logged) SetLogger(log *slog.Logger) { l.log = log }

func (l *logged) Close() {}

// A failed buffer conversion does not stop the start: it is logged, and the
// waiting rows stay as they were for a later start.
func TestStartSurvivesFailedBufferConversion(t *testing.T) {
	cfg := kwhConfig(t)
	dev := cfg.Devices[0].ID
	buf, err := buffer.Open(cfg.Buffer.Path, 1<<30)
	require.NoError(t, err)
	require.NoError(t, buf.Close())
	db, err := sql.Open("sqlite", cfg.Buffer.Path)
	require.NoError(t, err)
	defer func() { require.NoError(t, db.Close()) }()
	_, err = db.Exec(`INSERT INTO rows(kind,time_ms,device_id,tag_key,ival,quality) VALUES(1,1000,?,'e_act_del',5,0)`, dev)
	require.NoError(t, err)
	_, err = db.Exec(`CREATE TRIGGER stop BEFORE UPDATE ON rows BEGIN SELECT RAISE(ABORT,'power cut'); END`)
	require.NoError(t, err)

	var out bytes.Buffer
	a, err := New(cfg, Options{SkipHealth: true, Logger: slog.New(slog.NewTextHandler(&out, nil))})
	require.NoError(t, err)
	a.closeResources()
	assert.Contains(t, out.String(), "level=ERROR")
	assert.Contains(t, out.String(), "buffered counter rows could not be converted")
	var v int64
	require.NoError(t, db.QueryRow(`SELECT ival FROM rows WHERE kind=1`).Scan(&v))
	assert.Equal(t, int64(5), v)
}
