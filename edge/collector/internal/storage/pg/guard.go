package pg

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
)

// guard is the backend the collector runs with. A missing or wrong CA file, or
// a remote database without verify-full, never stops the collector (owner
// answers 117, 124): every call fails with storage.ErrSecureConnection, so the
// sink buffers. The CA file is read again on every Ping, so a fixed or replaced
// file is picked up without a restart.
type guard struct {
	db       config.Database
	password string

	mu     sync.Mutex
	store  *Store // nil until the settings are usable
	caSum  [sha256.Size]byte
	closed bool
}

func newGuard(ctx context.Context, db config.Database, password string) (*guard, error) {
	g := &guard{db: db, password: password}
	// Settings that are wrong in any other way still fail here, as before.
	if _, err := g.open(ctx); err != nil && !errors.Is(err, storage.ErrSecureConnection) {
		return nil, err
	}
	return g, nil
}

// open returns the store, building it (again) when the CA file has changed.
func (g *guard) open(ctx context.Context) (*Store, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.closed {
		return nil, errors.New("store: closed")
	}
	if err := g.db.TransportProblem(); err != nil {
		return nil, fmt.Errorf("%w: %w", storage.ErrSecureConnection, err)
	}
	var sum [sha256.Size]byte
	if path := g.db.SSLRootCert; path != "" {
		err := checkCAFile(path)
		var b []byte
		if err == nil {
			b, err = os.ReadFile(path)
		}
		if err != nil {
			if g.store != nil { // the certificate already loaded stays in use
				return g.store, nil
			}
			return nil, fmt.Errorf("%w: %w", storage.ErrSecureConnection, err)
		}
		sum = sha256.Sum256(b)
	}
	if g.store != nil && sum == g.caSum {
		return g.store, nil
	}
	s, err := New(ctx, g.db, g.password)
	if err != nil {
		return nil, err
	}
	if g.store != nil {
		go g.store.Close() // Close waits for connections in use
	}
	g.store, g.caSum = s, sum
	return s, nil
}

// secure marks certificate and TLS failures of a checked connection.
func (g *guard) secure(err error) error {
	if err == nil || (g.db.SSLMode != "require" && g.db.SSLMode != "verify-ca" && g.db.SSLMode != "verify-full") {
		return err
	}
	var ce *tls.CertificateVerificationError
	if errors.As(err, &ce) || strings.Contains(err.Error(), "server refused TLS") {
		return fmt.Errorf("%w: %w", storage.ErrSecureConnection, err)
	}
	return err
}

func (g *guard) Ping(ctx context.Context) error {
	s, err := g.open(ctx)
	if err != nil {
		return err
	}
	return g.secure(s.Ping(ctx))
}

func (g *guard) Sync(ctx context.Context, spec storage.SyncSpec) error {
	s, err := g.open(ctx)
	if err != nil {
		return err
	}
	return g.secure(s.Sync(ctx, spec))
}

func (g *guard) Write(ctx context.Context, b model.Batch, path storage.Path) (storage.WriteResult, error) {
	s, err := g.open(ctx)
	if err != nil {
		return storage.WriteResult{}, err
	}
	return s.Write(ctx, b, path)
}

func (g *guard) LatestCounters(ctx context.Context) (map[quality.Key]int64, error) {
	s, err := g.open(ctx)
	if err != nil {
		return nil, err
	}
	return s.LatestCounters(ctx)
}

// Beat is the collector heartbeat (see Store.Beat).
func (g *guard) Beat(ctx context.Context, version string, started bool) error {
	s, err := g.open(ctx)
	if err != nil {
		return err
	}
	return s.Beat(ctx, version, started)
}

func (g *guard) Classify(err error) (transient bool, code string) { return Classify(err) }

func (g *guard) Close() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.closed = true
	if g.store != nil {
		g.store.Close()
		g.store = nil
	}
}

// String describes the backend without any secret.
func (g *guard) String() string {
	return fmt.Sprintf("store{%s@%s:%d/%s}", g.db.User, g.db.Host, g.db.Port, g.db.Name)
}

// GoString implements fmt.GoStringer so %#v does not dump the password.
func (g *guard) GoString() string { return g.String() }

var _ storage.Backend = (*guard)(nil)
