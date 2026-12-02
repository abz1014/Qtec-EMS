package app

import (
	"fmt"
	"context"
	"net"
	"net/http"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/buffer"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
	"github.com/abz1014/Qtec-EMS/edge/collector/test/simserver"
)

const (
	maxStop  = 6 * time.Second
	pwEnvVar = "EMS_APP_TEST_PW"
)

// testConfig loads the dev config and points it at sim and a temp buffer.
func testConfig(t *testing.T, sim *simserver.Server) *config.Config {
	t.Helper()
	cfg, err := config.Load("../../config/site.dev.yaml")
	require.NoError(t, err)
	host, portStr, err := net.SplitHostPort(sim.Addr())
	require.NoError(t, err)
	port, err := strconv.Atoi(portStr)
	require.NoError(t, err)
	cfg.Connections[0].Host = host
	cfg.Connections[0].Port = port
	cfg.Buffer.Path = filepath.Join(t.TempDir(), "buffer.db")
	cfg.Health.Listen = "127.0.0.1:0"
	cfg.Polling.Fast = 200 * time.Millisecond
	cfg.Polling.Slow = time.Second
	cfg.Polling.SampleInterval = time.Second
	cfg.Database.FlushInterval = 200 * time.Millisecond
	cfg.Database.RetryInterval = time.Second
	cfg.Database.PasswordEnv = pwEnvVar
	return cfg
}

func startSim(t *testing.T) *simserver.Server {
	t.Helper()
	sim, err := simserver.Start("127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(sim.Stop)
	for u := uint8(10); u <= 13; u++ {
		simserver.LoadPM5500Defaults(sim, u)
	}
	return sim
}

func runApp(t *testing.T, a *App) (cancel func() time.Duration) {
	t.Helper()
	ctx, stop := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- a.Run(ctx) }()
	return func() time.Duration {
		start := time.Now()
		stop()
		select {
		case err := <-done:
			assert.NoError(t, err)
		case <-time.After(maxStop + 2*time.Second):
			t.Fatal("Run did not return")
		}
		return time.Since(start)
	}
}

func TestNoDatabaseBuffersAndStaysHealthy(t *testing.T) {
	sim := startSim(t)
	cfg := testConfig(t, sim)
	t.Setenv(pwEnvVar, "unused")
	// A port nobody listens on.
	l, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	cfg.Database.Host = "127.0.0.1"
	cfg.Database.Port = l.Addr().(*net.TCPAddr).Port
	cfg.Database.SSLMode = "disable"
	cfg.Database.ConnectTimeout = time.Second
	require.NoError(t, l.Close())

	a, err := New(cfg, Options{})
	require.NoError(t, err)
	stop := runApp(t, a)

	require.Eventually(t, func() bool { return a.buf.Stats().Counters >= 4 },
		10*time.Second, 100*time.Millisecond, "counters should reach the buffer")

	resp, err := http.Get("http://" + a.HealthAddr() + "/healthz")
	require.NoError(t, err)
	_ = resp.Body.Close()
	assert.Equal(t, http.StatusOK, resp.StatusCode)
	assert.False(t, a.Sink().DBUp())
	assert.NotEmpty(t, a.Live().Devices())

	assert.Less(t, stop(), maxStop)

	b, err := buffer.Open(cfg.Buffer.Path, 1<<30)
	require.NoError(t, err)
	t.Cleanup(func() { _ = b.Close() })
	st := b.Stats()
	assert.Positive(t, st.Counters)
	assert.GreaterOrEqual(t, st.Events, 2, "service_start and service_stop are buffered")
}

func TestMissingPasswordRunsBufferOnly(t *testing.T) {
	sim := startSim(t)
	cfg := testConfig(t, sim)
	cfg.Database.PasswordEnv = "EMS_APP_TEST_UNSET_PW"
	a, err := New(cfg, Options{SkipHealth: true})
	require.NoError(t, err)
	assert.Empty(t, a.HealthAddr())
	stop := runApp(t, a)
	require.Eventually(t, func() bool { return a.buf.Stats().Counters >= 4 },
		10*time.Second, 100*time.Millisecond)
	assert.Less(t, stop(), maxStop)
}

func TestSmokeWithDatabase(t *testing.T) {
	dsn := pgtest.New(t) // skips without EMS_TEST_DSN
	pc, err := pgx.ParseConfig(dsn)
	require.NoError(t, err)
	if pc.Password == "" {
		t.Skip("EMS_TEST_DSN has no password; the app reads it from the environment")
	}
	sim := startSim(t)
	cfg := testConfig(t, sim)
	t.Setenv(pwEnvVar, pc.Password)
	cfg.Database.Host = pc.Host
	cfg.Database.Port = int(pc.Port)
	cfg.Database.Name = pc.Database
	cfg.Database.User = pc.User
	cfg.Database.SSLMode = "disable"

	a, err := New(cfg, Options{})
	require.NoError(t, err)
	stop := runApp(t, a)
	time.Sleep(5 * time.Second)
	assert.Less(t, stop(), maxStop)

	ctx := context.Background()
	conn, err := pgx.Connect(ctx, dsn)
	require.NoError(t, err)
	defer func() { _ = conn.Close(ctx) }()
	n := func(q string, args ...any) int {
		var c int
		require.NoError(t, conn.QueryRow(ctx, q, args...).Scan(&c))
		return c
	}
	assert.Positive(t, n(`SELECT count(*) FROM counter_reading`))
	assert.Positive(t, n(`SELECT count(*) FROM sample`))
	// Sink.Close persists service_stop before Run returns, so no polling is needed; the
	// message says where the event went if it ever is not in the database.
	stats := fmt.Sprintf("sink stats at exit: %+v", a.Sink().Stats())
	assert.Equal(t, 1, n(`SELECT count(*) FROM event WHERE kind='service_start'`), stats)
	assert.Equal(t, 1, n(`SELECT count(*) FROM event WHERE kind='service_stop'`), stats)
}

func TestDriverOptionsCarrySerialSettings(t *testing.T) {
	cc := config.Connection{
		ID: "rs485", Type: config.TypeModbusRTU, SerialPort: "COM3", Baud: 19200,
		DataBits: 8, Parity: "even", StopBits: 1, Timeout: 500 * time.Millisecond,
	}
	got := driverOptions(cc)
	require.Equal(t, driver.Options{
		Type: "modbus_rtu", SerialPort: "COM3", Baud: 19200, DataBits: 8,
		Parity: "even", StopBits: 1, Timeout: 500 * time.Millisecond,
	}, got)

	tcp := driverOptions(config.Connection{Type: config.TypeModbusRTUOverTCP, Host: "10.0.0.5", Port: 4001, Timeout: time.Second})
	require.Equal(t, driver.Options{Type: "modbus_rtu_over_tcp", Host: "10.0.0.5", Port: 4001, Timeout: time.Second}, tcp)
}

func TestExampleConfigsLoad(t *testing.T) {
	for _, f := range []string{"site.rtu.example.yaml", "site.rtu-over-tcp.example.yaml"} {
		cfg, err := config.Load("../../config/" + f)
		require.NoError(t, err, f)
		require.Len(t, cfg.Devices, 4, f)
		cc := cfg.Connections[0]
		_, err = driver.New(driverOptions(cc)) // serial open is lazy; validates options
		require.NoError(t, err, f)
	}
}
