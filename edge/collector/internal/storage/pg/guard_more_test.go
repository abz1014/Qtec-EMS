package pg

import (
	"context"
	"crypto/tls"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgproto3"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/certtest"
)

// The app finds optional functions on the backend by type assertion, so a
// wrapper that misses one fails silently: every method of Store must be here.
func TestGuardHasEveryStoreMethod(t *testing.T) {
	g := reflect.TypeOf(&guard{})
	s := reflect.TypeOf(&Store{})
	for i := range s.NumMethod() {
		m := s.Method(i)
		gm, ok := g.MethodByName(m.Name)
		if !assert.True(t, ok, "guard has no %s", m.Name) {
			continue
		}
		assert.Equal(t, m.Type.NumIn(), gm.Type.NumIn(), m.Name)
		for j := 1; j < m.Type.NumIn() && j < gm.Type.NumIn(); j++ {
			assert.Equal(t, m.Type.In(j), gm.Type.In(j), m.Name)
		}
		assert.Equal(t, m.Type.NumOut(), gm.Type.NumOut(), m.Name)
	}
}

// answer listens and answers PostgreSQL's SSLRequest with reply; after 'S' it
// speaks TLS with cfg.
func answer(t *testing.T, reply byte, cfg *tls.Config) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer func() { _ = c.Close() }()
				_ = c.SetDeadline(time.Now().Add(5 * time.Second))
				if _, err := pgproto3.NewBackend(c, c).ReceiveStartupMessage(); err != nil {
					return
				}
				_, _ = c.Write([]byte{reply})
				if reply == 'S' {
					_ = tls.Server(c, cfg).Handshake()
				}
			}()
		}
	}()
	return ln.Addr().(*net.TCPAddr).Port
}

func TestGuardMarksEveryTLSFailure(t *testing.T) {
	next := time.Now().Add(24 * time.Hour)
	ca := certtest.NewCA(t, "ca", next)
	caPath := ca.Write(t, filepath.Join(t.TempDir(), "ca.pem"))
	otherPath := certtest.NewCA(t, "other", next).Write(t, filepath.Join(t.TempDir(), "other.pem"))
	oldTLS := &tls.Config{Certificates: []tls.Certificate{ca.Server(t, "localhost", next)},
		MinVersion: tls.VersionTLS10, MaxVersion: tls.VersionTLS11} //nolint:gosec // the server under test is too old
	for name, c := range map[string]struct {
		port               int
		mode, ca, password string
		want               string
	}{
		"server refused TLS":        {answer(t, 'N', nil), "require", "", "pw-secret-123", "server refused TLS"},
		"old TLS only":              {answer(t, 'S', oldTLS), "verify-full", caPath, "pw-secret-123", "protocol version"},
		"verify-ca, wrong CA":       {fakePG(t, ca.Server(t, "localhost", next)), "verify-ca", otherPath, "pw-secret-123", "unknown authority"},
		"password inside the error": {fakePG(t, ca.Server(t, "db.other.test", next)), "verify-full", caPath, "db.other.test", "certificate is valid for ***"},
	} {
		g, err := newGuard(context.Background(), config.Database{Host: "localhost", Port: c.port, Name: "d", User: "u",
			SSLMode: c.mode, SSLRootCert: c.ca, ConnectTimeout: 3 * time.Second}, c.password)
		require.NoError(t, err, name)
		for _, call := range []func() error{
			func() error { return pingGuard(g) },
			func() error { return g.Sync(context.Background(), storage.SyncSpec{Site: storage.SiteSpec{ID: "s"}}) },
		} {
			err = call()
			require.ErrorIs(t, err, storage.ErrSecureConnection, "%s: %v", name, err)
			assert.Contains(t, err.Error(), c.want, name)
			assert.NotContains(t, err.Error(), c.password, name)
		}
		g.Close()
	}
}

func TestGuardBadSettingsShownAtStart(t *testing.T) {
	_, err := newGuard(context.Background(), config.Database{Host: "localhost", Port: 5432, Name: "d", User: "u",
		SSLMode: "maybe"}, "pw")
	require.ErrorContains(t, err, "invalid database settings")
}

func TestGuardReplacedCertificateClosesOldPool(t *testing.T) {
	next := time.Now().Add(24 * time.Hour)
	ca := certtest.NewCA(t, "ca", next)
	p := ca.Write(t, filepath.Join(t.TempDir(), "ca.pem"))
	g, err := newGuard(context.Background(), config.Database{Host: "localhost", Port: fakePG(t, ca.Server(t, "localhost", next)),
		Name: "d", User: "u", SSLMode: "verify-full", SSLRootCert: p, ConnectTimeout: 3 * time.Second}, "pw")
	require.NoError(t, err)
	var logged strings.Builder
	log := slog.New(slog.NewTextHandler(&logged, nil))
	g.SetLogger(log)
	require.NoError(t, pingGuard(g))
	old := g.store
	assert.Same(t, log, old.log)

	require.NoError(t, os.WriteFile(p, append(append([]byte{}, ca.PEM...), certtest.NewCA(t, "extra", next).PEM...), 0o600))
	require.NoError(t, pingGuard(g))
	require.NotSame(t, old, g.store)
	assert.Same(t, log, g.store.log, "a rebuilt store gets the logger")
	assert.Eventually(t, func() bool {
		err := old.pool.Ping(context.Background())
		return err != nil && strings.Contains(err.Error(), "closed pool")
	}, 5*time.Second, 10*time.Millisecond)

	g.Close()
	require.ErrorContains(t, pingGuard(g), "closed")
	assert.Nil(t, g.store, "a closed backend is not built again")
}

// The logger given while no store can be built reaches the store built later.
func TestGuardLoggerBeforeStore(t *testing.T) {
	next := time.Now().Add(24 * time.Hour)
	ca := certtest.NewCA(t, "ca", next)
	p := filepath.Join(t.TempDir(), "ca.pem")
	g, err := newGuard(context.Background(), config.Database{Host: "localhost", Port: 1, Name: "d", User: "u",
		SSLMode: "verify-full", SSLRootCert: p}, "pw")
	require.NoError(t, err)
	defer g.Close()
	log := slog.New(slog.DiscardHandler)
	g.SetLogger(log)
	ca.Write(t, p)
	s, err := g.open(context.Background())
	require.NoError(t, err)
	assert.Same(t, log, s.log)
}
