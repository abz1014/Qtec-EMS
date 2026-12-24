package pg

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

// undefinedTable is PostgreSQL's code for a table that does not exist (migration 0026 not applied).
const undefinedTable = "42P01"

// markLastGoodSQL moves device_last_good (migration 0026, F-17) forward and never back, so late and out-of-order
// readings cannot rewind it. The stored time is never later than the database's current minute: on the live path ($4) a
// bucket ahead of it (the collector's own clock running fast) counts as that minute, on the backfill path it is left
// out. A stored value that is later than now (written before both clocks were corrected) is overwritten, so it cannot
// hide outages for ever. Devices are taken in one order so two writers cannot deadlock.
const markLastGoodSQL = `
INSERT INTO device_last_good AS g (device_id, last_good_at)
SELECT r.device_id, max(LEAST(r.bucket, date_trunc('minute', now())))
  FROM unnest($1::timestamptz[], $2::text[], $3::text[]) AS r(bucket, device_id, key)
  JOIN tag t ON t.device_id = r.device_id AND t.key = r.key AND NOT t.is_counter
 WHERE $4::boolean OR r.bucket <= now()
 GROUP BY r.device_id
 ORDER BY r.device_id
ON CONFLICT (device_id) DO UPDATE SET last_good_at = EXCLUDED.last_good_at
 WHERE g.last_good_at < EXCLUDED.last_good_at OR g.last_good_at > now()`

// markLastGoodTimeout bounds how long the extra statement holds the writer's single flush loop.
const markLastGoodTimeout = 5 * time.Second

// lastGoodPause is how long the update is skipped after a timeout or with migration 0026 missing, so that a long lock
// costs the flush loop one wait a minute, not one per batch (waiting on every batch could overflow the buffer). It is
// also the shortest time between two warnings about any other error.
var lastGoodPause = time.Minute

// lastGoodState remembers the failures of the update since it last worked. The zero value is "working".
type lastGoodState struct {
	mu     sync.Mutex
	until  time.Time // skipped until then
	paused bool      // a pause has been reported
	warned time.Time // the last warning
}

func (st *lastGoodState) skip() bool {
	st.mu.Lock()
	defer st.mu.Unlock()
	return time.Now().Before(st.until)
}

// pause skips the update and reports whether to warn: once until it works again.
func (st *lastGoodState) pause() (warn bool) {
	st.mu.Lock()
	defer st.mu.Unlock()
	st.until = time.Now().Add(lastGoodPause)
	if st.paused {
		return false
	}
	st.paused, st.warned = true, time.Now()
	return true
}

// failed is for an error that does not pause the update: it reports whether to warn, at most once per lastGoodPause.
func (st *lastGoodState) failed() (warn bool) {
	st.mu.Lock()
	defer st.mu.Unlock()
	if time.Since(st.warned) < lastGoodPause {
		return false
	}
	st.warned = time.Now()
	return true
}

// worked forgets the failures and reports whether one had been warned about.
func (st *lastGoodState) worked() (recovered bool) {
	st.mu.Lock()
	defer st.mu.Unlock()
	recovered = !st.warned.IsZero()
	st.until, st.paused, st.warned = time.Time{}, false, time.Time{}
	return recovered
}

// markLastGood records the newest good minute of each meter in a stored batch: one statement per batch that holds
// 1-minute rows, none otherwise. It runs after the batch is committed, so a failure loses nothing of that batch, but
// while it waits it holds the flush loop. After a timeout or with the table missing it is skipped for lastGoodPause.
// An error is returned only when it should be logged (see lastGoodState); success after one is logged here. A meter's value is put right only by a later batch with good data from it: a
// meter that stops right after a failed or skipped update keeps the older time.
func (s *Store) markLastGood(ctx context.Context, rows []model.Aggregate, live bool) error {
	var (
		buckets       []time.Time
		devices, keys []string
	)
	for _, g := range rows {
		if g.NGood > 0 {
			buckets, devices, keys = append(buckets, g.Bucket.UTC()), append(devices, g.DeviceID), append(keys, g.TagKey)
		}
	}
	if len(buckets) == 0 || s.lastGood.skip() {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, markLastGoodTimeout)
	defer cancel()
	_, err := s.pool.Exec(ctx, markLastGoodSQL, buckets, devices, keys, live)
	if err == nil {
		if s.lastGood.worked() {
			slog.Info("'last seen' time is updated again")
		}
		return nil
	}
	var pgErr *pgconn.PgError
	missing := errors.As(err, &pgErr) && pgErr.Code == undefinedTable
	if missing || errors.Is(ctx.Err(), context.DeadlineExceeded) {
		if !s.lastGood.pause() {
			return nil
		}
		return s.scrub(fmt.Errorf("store: last good reading (update paused, tried again every %s): %w", lastGoodPause, err))
	}
	if !s.lastGood.failed() {
		return nil
	}
	return s.scrub(fmt.Errorf("store: last good reading: %w", err))
}
