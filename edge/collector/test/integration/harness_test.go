package integration

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/app"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/buffer"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/metrics"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/sink"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
	"github.com/abz1014/Qtec-EMS/edge/collector/test/simserver"
	"github.com/abz1014/Qtec-EMS/edge/collector/test/tcpproxy"
)

// pwEnv is the environment variable the apps under test read the database
// password from. All tests share one database server, hence one password, so
// it is set once per process (t.Setenv is not allowed in parallel tests).
const pwEnv = "EMS_IT_DB_PASSWORD"

// Fast timing used by every scenario.
const (
	fastPoll     = 200 * time.Millisecond
	slowPoll     = time.Second
	sampleEvery  = time.Second
	reqTimeout   = 150 * time.Millisecond
	stopDeadline = 20 * time.Second
	devTemplate  = "schneider_pm5500"
	gwConnID     = "sim-gw1" // connection id used by config/site.dev.yaml
)

// counterTags are the five energy counter tags of the PM5500 template.
var counterTags = []string{"e_act_del", "e_act_rec", "e_react_del", "e_react_rec", "e_app_del"}

// Tags per device in the database: 34 register tags + pf_total_lead.
const (
	tagsPerDevice       = 35
	sampleTagsPerDevice = 30 // tagsPerDevice minus the 5 counters
)

var setenvOnce sync.Once

// env is the per-test environment: database, proxy and simulators.
type env struct {
	t     *testing.T
	pc    *pgx.ConnConfig
	proxy *tcpproxy.Proxy
	conn  *pgx.Conn // direct connection to the test database (test goroutine only)
}

// newEnv creates a database (skipping the test without EMS_TEST_DSN), a TCP
// proxy in front of it and a direct query connection. Call it after t.Parallel.
func newEnv(t *testing.T) *env {
	t.Helper()
	dsn := pgtest.New(t) // skips without EMS_TEST_DSN; drops the database in Cleanup
	pc, err := pgx.ParseConfig(dsn)
	require.NoError(t, err)
	if pc.Password == "" {
		t.Skip("EMS_TEST_DSN has no password; the app reads it from the environment")
	}
	setenvOnce.Do(func() { require.NoError(t, os.Setenv(pwEnv, pc.Password)) })

	proxy, err := tcpproxy.Start("127.0.0.1:0", net.JoinHostPort(pc.Host, strconv.Itoa(int(pc.Port))))
	require.NoError(t, err)
	t.Cleanup(func() { _ = proxy.Close() })

	conn, err := pgx.Connect(context.Background(), dsn)
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close(context.Background()) })

	return &env{t: t, pc: pc, proxy: proxy, conn: conn}
}

// startSim starts a Modbus simulator serving the PM5500 defaults for units.
// When the test ends it asserts the collector never wrote to it (scenario 11)
// and only used the read function codes 3 and 4.
func (e *env) startSim(units ...uint8) *simserver.Server {
	e.t.Helper()
	sim, err := simserver.Start("127.0.0.1:0")
	require.NoError(e.t, err)
	for _, u := range units {
		simserver.LoadPM5500Defaults(sim, u)
	}
	e.t.Cleanup(func() {
		sim.Stop()
		assert.Zero(e.t, sim.WriteAttempts(), "the collector must never write to a device")
		bad := 0
		for _, r := range sim.Requests() {
			if r.FC != 3 && r.FC != 4 {
				bad++
			}
		}
		assert.Zero(e.t, bad, "only read function codes 3 and 4 may reach a device")
	})
	return sim
}

// unitRange returns the unit ids from..from+n-1.
func unitRange(from uint8, n int) []uint8 {
	out := make([]uint8, n)
	for i := range out {
		out[i] = from + uint8(i)
	}
	return out
}

func setAddr(c *config.Connection, sim *simserver.Server) {
	host, portStr, err := net.SplitHostPort(sim.Addr())
	if err != nil {
		panic(err)
	}
	port, err := strconv.Atoi(portStr)
	if err != nil {
		panic(err)
	}
	c.Host, c.Port = host, port
}

// baseConfig loads config/site.dev.yaml and points it at sim (connection
// sim-gw1, devices mtr-10..mtr-13 on units 10..13), at the database proxy and
// at a fresh buffer file, with the fast test timing.
func (e *env) baseConfig(sim *simserver.Server) *config.Config {
	e.t.Helper()
	cfg, err := config.Load("../../config/site.dev.yaml")
	require.NoError(e.t, err)

	setAddr(&cfg.Connections[0], sim)
	cfg.Connections[0].Timeout = reqTimeout
	cfg.Connections[0].Retries = 1

	cfg.Polling.Fast = fastPoll
	cfg.Polling.Slow = slowPoll
	cfg.Polling.SampleInterval = sampleEvery

	host, portStr, err := net.SplitHostPort(e.proxy.Addr())
	require.NoError(e.t, err)
	port, err := strconv.Atoi(portStr)
	require.NoError(e.t, err)
	cfg.Database.Host, cfg.Database.Port = host, port
	cfg.Database.Name = e.pc.Database
	cfg.Database.User = e.pc.User
	cfg.Database.SSLMode = "disable"
	cfg.Database.PasswordEnv = pwEnv
	cfg.Database.PasswordFile = ""
	cfg.Database.FlushInterval = 200 * time.Millisecond
	cfg.Database.RetryInterval = time.Second
	cfg.Database.ConnectTimeout = 2 * time.Second

	cfg.Buffer.Path = filepath.Join(e.t.TempDir(), "buffer.db")
	cfg.Health.Listen = "127.0.0.1:0"
	return cfg
}

// setDevices replaces the device list with one device per unit on connection
// connID, named mtr-<unit>.
func setDevices(cfg *config.Config, connID string, units []uint8) {
	proto := cfg.Devices[0]
	cfg.Devices = nil
	for _, u := range units {
		cfg.Devices = append(cfg.Devices, mkDevice(proto, fmt.Sprintf("mtr-%d", u), connID, u))
	}
}

func mkDevice(proto config.Device, id, connID string, unit uint8) config.Device {
	d := proto
	d.ID, d.Name, d.Connection, d.UnitID = id, id, connID, int(unit)
	d.Template = devTemplate
	return d
}

// addDirect adds a direct (non-gateway) connection to sim with one device id
// on unit 10.
func addDirect(cfg *config.Config, id string, sim *simserver.Server) {
	c := cfg.Connections[0]
	c.ID = id
	setAddr(&c, sim)
	cfg.Connections = append(cfg.Connections, c)
	cfg.Devices = append(cfg.Devices, mkDevice(cfg.Devices[0], id, id, 10))
}

// deviceIDs lists the configured device ids.
func deviceIDs(cfg *config.Config) []string {
	out := make([]string, 0, len(cfg.Devices))
	for _, d := range cfg.Devices {
		out = append(out, d.ID)
	}
	return out
}

// logger returns a logger for the app under test: discarded unless EMS_IT_LOG
// is set (then debug logs go to stderr, handy when a CI run fails).
func logger() *slog.Logger {
	if os.Getenv("EMS_IT_LOG") == "" {
		return nil
	}
	return slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelDebug}))
}

// running is a collector instance started by env.start.
type running struct {
	app  *app.App
	stop func() // cancels the app and waits for Run to return; idempotent
}

// stats returns the sink counters of the instance (valid after stop too).
func (r *running) stats() sink.Stats { return r.app.Sink().Stats() }

// start builds the app from cfg and runs it in a goroutine. It is stopped at
// test end at the latest.
func (e *env) start(cfg *config.Config) *running {
	e.t.Helper()
	a, err := app.New(cfg, app.Options{Logger: logger()})
	require.NoError(e.t, err)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- a.Run(ctx) }()

	var once sync.Once
	r := &running{app: a}
	r.stop = func() {
		once.Do(func() {
			cancel()
			select {
			case err := <-done:
				assert.NoError(e.t, err, "app.Run")
			case <-time.After(stopDeadline):
				e.t.Error("app.Run did not return after cancellation")
			}
		})
	}
	e.t.Cleanup(r.stop)
	return r
}

// probeBuffer opens a read-only view (Stats only) of the SQLite buffer at path
// while the app uses it.
func (e *env) probeBuffer(path string) *buffer.Buffer {
	e.t.Helper()
	b, err := buffer.Open(path, 1<<40)
	require.NoError(e.t, err)
	e.t.Cleanup(func() { _ = b.Close() })
	return b
}

// eventually polls cond in the test goroutine until it holds or timeout passes.
func eventually(t *testing.T, timeout time.Duration, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		if cond() {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out after %s waiting for: %s", timeout, what)
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// ---- database queries (test goroutine only) ----

// ctx is the context of every query; the go test timeout bounds a hung query.
func (e *env) ctx() context.Context { return context.Background() }

// n runs a query returning one integer.
func (e *env) n(q string, args ...any) int {
	e.t.Helper()
	var v int
	require.NoError(e.t, e.conn.QueryRow(e.ctx(), q, args...).Scan(&v), q)
	return v
}

// totalRows is the number of rows in sample, sample_1m, counter_reading and event.
func (e *env) totalRows() int {
	return e.n(`SELECT (SELECT count(*) FROM sample) + (SELECT count(*) FROM sample_1m)
		+ (SELECT count(*) FROM counter_reading) + (SELECT count(*) FROM event)`)
}

// reading is one stored sample or counter row.
type reading struct {
	Value   *float64
	Quality int16
}

// latestSample returns the newest sample row of dev/tag.
func (e *env) latestSample(dev, tag string) (reading, bool) {
	e.t.Helper()
	var r reading
	err := e.conn.QueryRow(e.ctx(), `SELECT s.value, s.quality FROM sample s JOIN tag t ON t.id = s.tag_id
		WHERE t.device_id = $1 AND t.key = $2 ORDER BY s.time DESC LIMIT 1`, dev, tag).Scan(&r.Value, &r.Quality)
	if errors.Is(err, pgx.ErrNoRows) {
		return r, false
	}
	require.NoError(e.t, err)
	return r, true
}

// latestCounter returns the newest counter_reading row of dev/tag.
func (e *env) latestCounter(dev, tag string) (val *int64, quality int16, ok bool) {
	e.t.Helper()
	err := e.conn.QueryRow(e.ctx(), `SELECT c.value::bigint, c.quality FROM counter_reading c JOIN tag t ON t.id = c.tag_id
		WHERE t.device_id = $1 AND t.key = $2 ORDER BY c.time DESC LIMIT 1`, dev, tag).Scan(&val, &quality)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, 0, false
	}
	require.NoError(e.t, err)
	return val, quality, true
}

// counterRows counts counter_reading rows of dev (optionally only those with
// the given quality; pass -1 for all).
func (e *env) counterRows(dev string, quality int) int {
	e.t.Helper()
	return e.n(`SELECT count(*) FROM counter_reading c JOIN tag t ON t.id = c.tag_id
		WHERE t.device_id = $1 AND ($2::int < 0 OR c.quality = $2::int)`, dev, quality)
}

// sampleRows counts sample rows of dev with the given quality (-1 for all).
func (e *env) sampleRows(dev string, quality int) int {
	e.t.Helper()
	return e.n(`SELECT count(*) FROM sample s JOIN tag t ON t.id = s.tag_id
		WHERE t.device_id = $1 AND ($2::int < 0 OR s.quality = $2::int)`, dev, quality)
}

// badRows counts non-good (quality <> 0) rows in sample and counter_reading
// of the given devices (all devices when none is given).
func (e *env) badRows(devs ...string) int {
	e.t.Helper()
	if devs == nil {
		devs = []string{}
	}
	return e.n(`SELECT (SELECT count(*) FROM sample s JOIN tag t ON t.id = s.tag_id
			WHERE s.quality <> 0 AND (cardinality($1::text[]) = 0 OR t.device_id = ANY($1::text[])))
		+ (SELECT count(*) FROM counter_reading c JOIN tag t ON t.id = c.tag_id
			WHERE c.quality <> 0 AND (cardinality($1::text[]) = 0 OR t.device_id = ANY($1::text[])))`, devs)
}

// event is one row of the event table.
type event struct {
	Time   time.Time
	Device *string
	Kind   string
	Detail map[string]any
}

// events returns the events of kind (all devices when dev is empty), oldest first.
func (e *env) events(kind, dev string) []event {
	e.t.Helper()
	rows, err := e.conn.Query(e.ctx(), `SELECT time, device_id, kind, detail FROM event
		WHERE kind = $1 AND ($2::text = '' OR device_id = $2::text) ORDER BY time, id`, kind, dev)
	require.NoError(e.t, err)
	defer rows.Close()
	var out []event
	for rows.Next() {
		var ev event
		require.NoError(e.t, rows.Scan(&ev.Time, &ev.Device, &ev.Kind, &ev.Detail))
		out = append(out, ev)
	}
	require.NoError(e.t, rows.Err())
	return out
}

// counterTimes returns the times of all counter_reading rows of dev/tag, oldest first.
func (e *env) counterTimes(dev, tag string) []time.Time {
	e.t.Helper()
	rows, err := e.conn.Query(e.ctx(), `SELECT c.time FROM counter_reading c JOIN tag t ON t.id = c.tag_id
		WHERE t.device_id = $1 AND t.key = $2 ORDER BY c.time`, dev, tag)
	require.NoError(e.t, err)
	defer rows.Close()
	var out []time.Time
	for rows.Next() {
		var ts time.Time
		require.NoError(e.t, rows.Scan(&ts))
		out = append(out, ts)
	}
	require.NoError(e.t, rows.Err())
	return out
}

// waitLive waits until every device has at least polls good counter rows per
// counter tag and all its sample tags.
func (e *env) waitLive(timeout time.Duration, devs []string, polls int) {
	e.t.Helper()
	eventually(e.t, timeout, fmt.Sprintf("devices %v live (%d slow polls)", devs, polls), func() bool {
		for _, d := range devs {
			if e.counterRows(d, 0) < polls*len(counterTags) {
				return false
			}
			if e.n(`SELECT count(DISTINCT t.key) FROM sample s JOIN tag t ON t.id = s.tag_id
				WHERE t.device_id = $1 AND s.quality = 0`, d) < sampleTagsPerDevice {
				return false
			}
		}
		return true
	})
}

// checkCounterSeries asserts, for every counter tag of devs, that the stored
// rows have no duplicate times, no gap above maxGap, and that the energy-block tags of
// one device have the same number of rows (a slow poll writes all four). It
// returns the total number of counter_reading rows of devs.
func (e *env) checkCounterSeries(devs []string, maxGap time.Duration) int {
	e.t.Helper()
	total := 0
	for _, d := range devs {
		perDevice := -1
		for _, tag := range counterTags {
			times := e.counterTimes(d, tag)
			require.GreaterOrEqual(e.t, len(times), 3, "%s/%s: too few counter rows", d, tag)
			distinct := e.n(`SELECT count(DISTINCT c.time) FROM counter_reading c JOIN tag t ON t.id = c.tag_id
				WHERE t.device_id = $1 AND t.key = $2`, d, tag)
			assert.Equal(e.t, len(times), distinct, "%s/%s: count != count(distinct time)", d, tag)
			var worst time.Duration
			for i := 1; i < len(times); i++ {
				worst = max(worst, times[i].Sub(times[i-1]))
			}
			assert.LessOrEqual(e.t, worst, maxGap, "%s/%s: gap in counter_reading", d, tag)
			// e_app_del is polled in its own block, so its row count may differ
			// from the energy block's (e.g. after buffer eviction).
			if tag != "e_app_del" {
				if perDevice < 0 {
					perDevice = len(times)
				}
				assert.Equal(e.t, perDevice, len(times), "%s/%s: tags of one device have different row counts", d, tag)
			}
			total += len(times)
		}
	}
	return total
}

// ---- process-global metrics (assert only deltas, and only in tests that run alone) ----

// counterMetric reads one labelled sample of a counter family from the metrics registry.
func counterMetric(t *testing.T, family, label, value string) float64 {
	t.Helper()
	mfs, err := metrics.Registry().Gather()
	require.NoError(t, err)
	for _, mf := range mfs {
		if mf.GetName() != family {
			continue
		}
		for _, m := range mf.GetMetric() {
			for _, l := range m.GetLabel() {
				if l.GetName() == label && l.GetValue() == value {
					return m.GetCounter().GetValue()
				}
			}
		}
	}
	return 0
}

// enqueuedMetric is ems_rows_enqueued_total{table}.
func enqueuedMetric(t *testing.T, table string) float64 {
	t.Helper()
	return counterMetric(t, "ems_rows_enqueued_total", "table", table)
}

// droppedMetric is ems_buffer_dropped_rows_total{kind}.
func droppedMetric(t *testing.T, kind string) float64 {
	t.Helper()
	return counterMetric(t, "ems_buffer_dropped_rows_total", "kind", kind)
}
