package pg

import (
	"context"
	"fmt"
)

// Beat records the collector's sign of life in collector_heartbeat (migration 0022; plan item F-17): one row,
// written with the database clock so the API never compares two machines' clocks. started = true marks a new start
// (started_at moves); first_started_at is set once, on the very first beat, and never changed. The error is returned
// to the caller, which only logs it: a failed beat must never stop polling or buffering.
func (s *Store) Beat(ctx context.Context, version string, started bool) error {
	_, err := s.pool.Exec(ctx, `
INSERT INTO collector_heartbeat (id, first_started_at, started_at, beat_at, version)
VALUES (1, now(), now(), now(), $1)
ON CONFLICT (id) DO UPDATE
   SET beat_at    = now(),
       version    = EXCLUDED.version,
       started_at = CASE WHEN $2::boolean THEN now() ELSE collector_heartbeat.started_at END`,
		version, started)
	if err != nil {
		return s.scrub(fmt.Errorf("store: heartbeat: %w", err))
	}
	return nil
}
