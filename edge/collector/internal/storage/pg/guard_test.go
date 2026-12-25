package pg

import (
	"context"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/certtest"
)

func pingGuard(g *guard) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return g.Ping(ctx)
}

// TestGuard: one running backend per case, fixed without a restart.
func TestGuard(t *testing.T) {
	dir := t.TempDir()
	next := time.Now().Add(24 * time.Hour)
	ca := certtest.NewCA(t, "site ca", next)
	other := certtest.NewCA(t, "other ca", next)
	expired := certtest.NewCA(t, "expired ca", time.Now().Add(-time.Hour))
	open := func(t *testing.T, port int, caPath string) *guard {
		t.Helper()
		g, err := newGuard(context.Background(), config.Database{Host: "localhost", Port: port, Name: "d", User: "u",
			SSLMode: "verify-full", SSLRootCert: caPath, ConnectTimeout: 3 * time.Second}, "pw-secret-123")
		require.NoError(t, err)
		t.Cleanup(g.Close)
		return g
	}
	insecure := func(t *testing.T, err error, want string) {
		t.Helper()
		require.ErrorIs(t, err, storage.ErrSecureConnection)
		assert.Contains(t, err.Error(), want)
		assert.NotContains(t, err.Error(), "pw-secret-123")
		transient, _ := Classify(err)
		assert.True(t, transient, "rows must be buffered")
	}
	good := fakePG(t, ca.Server(t, "localhost", next))

	t.Run("good", func(t *testing.T) {
		require.NoError(t, pingGuard(open(t, good, ca.Write(t, filepath.Join(dir, "good.pem")))))
	})
	t.Run("missing file, added while running", func(t *testing.T) {
		p := filepath.Join(dir, "late.pem")
		g := open(t, good, p)
		insecure(t, pingGuard(g), "cannot be read")
		ca.Write(t, p)
		require.NoError(t, pingGuard(g))
		require.NoError(t, os.Remove(p))
		require.NoError(t, pingGuard(g), "the loaded certificate stays in use")
	})
	t.Run("not a certificate, fixed while running", func(t *testing.T) {
		p := filepath.Join(dir, "text.pem")
		require.NoError(t, os.WriteFile(p, []byte("x"), 0o600))
		g := open(t, good, p)
		insecure(t, pingGuard(g), "no PEM certificate")
		ca.Write(t, p)
		require.NoError(t, pingGuard(g))
	})
	t.Run("wrong issuer, fixed while running", func(t *testing.T) {
		p := other.Write(t, filepath.Join(dir, "other.pem"))
		g := open(t, good, p)
		insecure(t, pingGuard(g), "unknown authority")
		ca.Write(t, p)
		require.NoError(t, pingGuard(g))
	})
	t.Run("wrong name", func(t *testing.T) {
		g := open(t, fakePG(t, ca.Server(t, "db.other.test", next)), ca.Write(t, filepath.Join(dir, "n.pem")))
		insecure(t, pingGuard(g), "db.other.test")
	})
	t.Run("expired server certificate", func(t *testing.T) {
		g := open(t, fakePG(t, ca.Server(t, "localhost", time.Now().Add(-time.Hour))), ca.Write(t, filepath.Join(dir, "s.pem")))
		insecure(t, pingGuard(g), "expired")
	})
	t.Run("expired CA", func(t *testing.T) {
		g := open(t, fakePG(t, expired.Server(t, "localhost", next)), expired.Write(t, filepath.Join(dir, "e.pem")))
		insecure(t, pingGuard(g), "expired")
	})
}

func TestGuardRemoteNeedsVerifyFull(t *testing.T) {
	for _, mode := range []string{"disable", "allow", "prefer", "require", "verify-ca"} {
		db := config.Database{Host: "db.example.invalid", Port: 5432, Name: "d", User: "u", SSLMode: mode}
		g, err := newGuard(context.Background(), db, "pw")
		require.NoError(t, err, "%s: the collector must still start", mode)
		err = pingGuard(g)
		require.True(t, errors.Is(err, storage.ErrSecureConnection), "%s: %v", mode, err)
		assert.Contains(t, err.Error(), "verify-full", mode)
		assert.Nil(t, g.store, "%s: nothing may be dialled", mode)
		g.Close()
	}
}

func TestGuardSamePCUnchanged(t *testing.T) {
	ca := certtest.NewCA(t, "ca", time.Now().Add(time.Hour))
	port := fakePG(t, ca.Server(t, "whatever", time.Now().Add(time.Hour)))
	g, err := newGuard(context.Background(), config.Database{Host: "localhost", Port: port, Name: "d", User: "u",
		SSLMode: "prefer", ConnectTimeout: 3 * time.Second}, "pw")
	require.NoError(t, err)
	defer g.Close()
	require.NoError(t, pingGuard(g)) // prefer on this PC does not check the certificate
}

// Database away at start: an ordinary outage (not a certificate alarm), and the
// same running backend connects when it appears.
func TestGuardDatabaseAwayAtStart(t *testing.T) {
	next := time.Now().Add(24 * time.Hour)
	ca := certtest.NewCA(t, "ca", next)
	server := fakePG(t, ca.Server(t, "localhost", next))
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	addr := ln.Addr().String()
	port := ln.Addr().(*net.TCPAddr).Port
	require.NoError(t, ln.Close())

	g, err := newGuard(context.Background(), config.Database{Host: "localhost", Port: port, Name: "d", User: "u",
		SSLMode: "verify-full", SSLRootCert: ca.Write(t, filepath.Join(t.TempDir(), "ca.pem")),
		ConnectTimeout: 3 * time.Second}, "pw")
	require.NoError(t, err)
	defer g.Close()
	err = pingGuard(g)
	require.Error(t, err)
	assert.NotErrorIs(t, err, storage.ErrSecureConnection)

	ln, err = net.Listen("tcp", addr)
	require.NoError(t, err)
	defer func() { _ = ln.Close() }()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer func() { _ = c.Close() }()
				b, err := net.Dial("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(server)))
				if err != nil {
					return
				}
				defer func() { _ = b.Close() }()
				go func() { _, _ = io.Copy(b, c) }()
				_, _ = io.Copy(c, b)
			}()
		}
	}()
	require.NoError(t, pingGuard(g))
}
