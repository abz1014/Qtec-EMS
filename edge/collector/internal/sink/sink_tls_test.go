package sink_test

import (
	"bytes"
	"context"
	"log/slog"
	"net"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/buffer"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/sink"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
	_ "github.com/abz1014/Qtec-EMS/edge/collector/internal/storage/backends"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/certtest"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

type lockedLog struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedLog) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedLog) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

func tlsSink(t *testing.T, db config.Database, password string, maxBytes int64, spec storage.SyncSpec) (*sink.Sink, *buffer.Buffer, *lockedLog) {
	t.Helper()
	st, err := storage.Open(context.Background(), db, password)
	require.NoError(t, err, "a certificate problem must not stop the start")
	t.Cleanup(st.Close)
	buf, err := buffer.Open(filepath.Join(t.TempDir(), "buffer.db"), maxBytes)
	require.NoError(t, err)
	t.Cleanup(func() { _ = buf.Close() })
	logs := &lockedLog{}
	s := sink.New(st, buf, sink.Config{FlushInterval: 50 * time.Millisecond, RetryInterval: 100 * time.Millisecond},
		spec, slog.New(slog.NewTextHandler(logs, nil)))
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); s.Run(ctx) }()
	t.Cleanup(func() { cancel(); <-done })
	return s, buf, logs
}

func counters(from, n int) model.Batch {
	var b model.Batch
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for i := from; i < from+n; i++ {
		val := int64(i)
		b.Counters = append(b.Counters, model.CounterReading{DeviceID: "d1", TagKey: "kwh",
			Time: start.Add(time.Duration(i) * time.Second), Value: &val, Quality: model.QualityGood})
	}
	return b
}

// The buffer fills while the certificate is missing: the collector keeps
// taking readings, evicts as before and says so; the problem is logged once.
func TestSinkBufferFullWithoutCertificate(t *testing.T) {
	s, buf, logs := tlsSink(t, config.Database{Host: "localhost", Port: 1, Name: "d", User: "u",
		SSLMode: "verify-full", SSLRootCert: filepath.Join(t.TempDir(), "nope.pem")}, "pw", 128<<10, storage.SyncSpec{})
	for i := 0; i < 40; i++ {
		s.Enqueue(counters(i*200, 200))
		time.Sleep(20 * time.Millisecond)
	}
	require.Eventually(t, func() bool { return strings.Contains(logs.String(), "buffer full") }, 30*time.Second, 50*time.Millisecond)
	assert.False(t, s.DBUp())
	assert.True(t, s.BufferWritable())
	st := buf.Stats()
	assert.NotZero(t, st)
	assert.Equal(t, 1, strings.Count(logs.String(), "DATABASE CERTIFICATE OR SECURE CONNECTION PROBLEM"))
}

// Real database behind a TLS front: rows taken without the certificate all
// arrive once the file is put in place, with no restart.
func TestSinkDeliversAfterCertificateFixed(t *testing.T) {
	dsn := pgtest.New(t) // skips without EMS_TEST_DSN
	pc, err := pgx.ParseConfig(dsn)
	require.NoError(t, err)
	next := time.Now().Add(24 * time.Hour)
	ca := certtest.NewCA(t, "ca", next)
	port := certtest.Front(t, ca.Server(t, "localhost", next), net.JoinHostPort(pc.Host, strconv.Itoa(int(pc.Port))))
	caPath := filepath.Join(t.TempDir(), "ca.pem")

	spec := storage.SyncSpec{
		Site: storage.SiteSpec{ID: "s1", Name: "s1", Timezone: "UTC"},
		Devices: []storage.DeviceSpec{{ID: "d1", Name: "d1", Template: "t", UnitID: 1, Connection: "c1", Enabled: true,
			Tags: []storage.TagSpec{{Key: "kwh", Unit: "Wh", IsCounter: true}}}},
	}
	s, _, logs := tlsSink(t, config.Database{Host: "localhost", Port: port, Name: pc.Database, User: pc.User,
		SSLMode: "verify-full", SSLRootCert: caPath, ConnectTimeout: 5 * time.Second}, pc.Password, 1<<30, spec)

	s.Enqueue(counters(0, 500))
	require.Eventually(t, func() bool { return s.Stats().Buffered == 500 }, 20*time.Second, 50*time.Millisecond, logs.String)
	assert.False(t, s.DBUp())

	ca.Write(t, caPath)
	s.Enqueue(counters(500, 10))

	ctx := context.Background()
	conn, err := pgx.Connect(ctx, dsn)
	require.NoError(t, err)
	defer func() { _ = conn.Close(ctx) }()
	require.Eventually(t, func() bool {
		var n int
		return conn.QueryRow(ctx, `SELECT count(*) FROM counter_reading`).Scan(&n) == nil && n == 510
	}, 30*time.Second, 100*time.Millisecond, logs.String)
}

// An expired server certificate, tried again and again for some seconds: one
// error line.
func TestSinkExpiredCertificateLoggedOnce(t *testing.T) {
	ca := certtest.NewCA(t, "ca", time.Now().Add(24*time.Hour))
	port := certtest.Front(t, ca.Server(t, "localhost", time.Now().Add(-time.Hour)), "127.0.0.1:1")
	_, _, logs := tlsSink(t, config.Database{Host: "localhost", Port: port, Name: "d", User: "u",
		SSLMode: "verify-full", SSLRootCert: ca.Write(t, filepath.Join(t.TempDir(), "ca.pem")),
		ConnectTimeout: 3 * time.Second}, "pw", 1<<20, storage.SyncSpec{})
	require.Eventually(t, func() bool { return strings.Contains(logs.String(), "has expired") }, 10*time.Second, 50*time.Millisecond)
	time.Sleep(3 * time.Second)
	assert.Equal(t, 1, strings.Count(logs.String(), "DATABASE CERTIFICATE OR SECURE CONNECTION PROBLEM"), logs.String())
	assert.Contains(t, logs.String(), "level=ERROR")
}
