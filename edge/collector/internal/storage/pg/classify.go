package pg

import (
	"context"
	"errors"
	"net"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
)

// Classify implements storage.Backend. Transient errors (connection problems,
// timeouts, cancellation, SQLSTATE classes 08, 40, 53, 57, 58) mean the
// database is unavailable and trigger the outage path. Everything that the
// database or the store rejected because of the rows themselves (any other
// SQLSTATE, store validation, unserialisable event detail) is non-transient:
// the database stays up and the bad rows are isolated. Unknown errors are
// treated as transient, the safe default (rows are buffered, never dropped).
// The returned code is the SQLSTATE, or "" when err carries none.
func (s *Store) Classify(err error) (transient bool, code string) {
	return Classify(err)
}

// Classify is the stateless implementation of Store.Classify.
func Classify(err error) (transient bool, code string) {
	var pe *pgconn.PgError
	hasPE := errors.As(err, &pe)
	if hasPE {
		code = pe.Code
	}
	return isTransient(err), code
}

func isTransient(err error) bool {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var pe *pgconn.PgError
	if errors.As(err, &pe) {
		if len(pe.Code) < 2 {
			return true
		}
		switch pe.Code[:2] {
		case "08", "40", "53", "57", "58":
			return true
		}
		return false
	}
	var ne net.Error
	if errors.As(err, &ne) {
		return true
	}
	// Write errors that are not PgErrors but are caused by the rows.
	return !errors.Is(err, storage.ErrInvalidBatch) && !errors.Is(err, storage.ErrInvalidEventDetail)
}
