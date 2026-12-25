// Package storage is the database-neutral storage layer of the collector. It
// defines the Backend interface the sink and the application depend on, the
// neutral types exchanged with a backend (SyncSpec, WriteResult, Path, ...)
// and Open, which selects the backend named by database.engine.
//
// Backends live in sub-packages (pg is the PostgreSQL/TimescaleDB one) and
// register themselves with Register; import internal/storage/backends to link
// every backend that this build supports.
package storage

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"sync"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
)

// ErrSecureConnection marks an error caused by the database connection not
// being secure: a certificate that is missing or wrong, or a remote database
// without verify-full. The rows stay buffered; the sink logs it loudly.
var ErrSecureConnection = errors.New("secure database connection not possible")

// Backend is the database side of the collector.
type Backend interface {
	// Ping checks that the database is reachable.
	Ping(ctx context.Context) error
	// Sync makes the database configuration match spec (idempotent).
	Sync(ctx context.Context, spec SyncSpec) error
	// Write idempotently stores one batch; path labels the written-rows metric.
	Write(ctx context.Context, b model.Batch, path Path) (WriteResult, error)
	// LatestCounters returns the latest good counter reading per counter tag.
	LatestCounters(ctx context.Context) (map[quality.Key]int64, error)
	// Close releases all connections.
	Close()
	// Classify reports whether a Write/Sync/Ping error means the database is
	// unavailable (transient: buffer and retry) or the rows themselves were
	// rejected (not transient: isolate and dead-letter), plus a backend
	// specific error code (the SQLSTATE for PostgreSQL, "" when none).
	// Unknown errors are transient, the safe default.
	Classify(err error) (transient bool, code string)
}

// Factory builds a Backend for the configured database. It must not connect.
type Factory func(ctx context.Context, db config.Database, password string) (Backend, error)

var (
	mu        sync.RWMutex
	factories = map[string]Factory{}
)

// Register makes a backend available under an engine name. It is meant to be
// called from the backend package's init.
func Register(engine string, f Factory) {
	mu.Lock()
	defer mu.Unlock()
	if _, dup := factories[engine]; dup {
		panic("storage: duplicate backend " + engine)
	}
	factories[engine] = f
}

// Open builds the backend selected by db.Engine (empty means postgres). It
// does not connect: use Backend.Ping.
func Open(ctx context.Context, db config.Database, password string) (Backend, error) {
	engine := db.EngineName()
	mu.RLock()
	f, ok := factories[engine]
	mu.RUnlock()
	if !ok {
		mu.RLock()
		names := make([]string, 0, len(factories))
		for n := range factories {
			names = append(names, n)
		}
		mu.RUnlock()
		sort.Strings(names)
		return nil, fmt.Errorf("storage: database engine %q is not available in this build (available: %v)", engine, names)
	}
	return f(ctx, db, password)
}
