package pgtest

import (
	"context"
	"fmt"
	"os"

	"github.com/jackc/pgx/v5"
)

// migrateLockKey is the fixed key of the cluster-wide advisory lock that
// serializes migration apply/rollback across test packages and processes.
const migrateLockKey int64 = 0x454d535f4d494752 // "EMS_MIGR"

// lockMigrations takes a session-level advisory lock on the cluster named by
// EMS_TEST_DSN and returns the function that releases it.
//
// Go runs test packages as parallel processes. Migration 0007 (and its down
// script) creates, grants to and drops owned objects of the cluster-wide role
// ems_app_rw. Roles are shared by every database in a cluster, so two packages
// doing this at once fail with "tuple concurrently updated". Advisory locks are
// per database, so the lock connection always goes to the DSN's own database
// (the admin database), never to a throwaway test database.
func lockMigrations(ctx context.Context) (release func(), err error) {
	adminDSN := os.Getenv(EnvDSN)
	if adminDSN == "" {
		return nil, fmt.Errorf("%s not set", EnvDSN)
	}
	c, err := pgx.Connect(ctx, adminDSN)
	if err != nil {
		return nil, fmt.Errorf("connect for migration lock: %w", err)
	}
	if _, err := c.Exec(ctx, "SELECT pg_advisory_lock($1)", migrateLockKey); err != nil {
		_ = c.Close(context.Background())
		return nil, fmt.Errorf("take migration lock: %w", err)
	}
	// Closing the session also drops the lock, so a crashed test cannot leave
	// it held; the explicit unlock keeps the happy path tidy.
	return func() {
		bg := context.Background()
		_, _ = c.Exec(bg, "SELECT pg_advisory_unlock($1)", migrateLockKey)
		_ = c.Close(bg)
	}, nil
}
