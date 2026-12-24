package pg

import (
	"context"
	"errors"
	"fmt"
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
// costs the flush loop one wait a minute, not one per batch (waiting on every batch could overflow the buffer).
var lastGoodPause = time.Minute

// pauseState is the skip after such a failure. The zero value is "not paused".
type pauseState struct {
	mu     sync.Mutex
	until  time.Time
	logged bool // the current outage has been reported
}

func (p *pauseState) active() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return time.Now().Before(p.until)
}

// start pauses the update and reports whether this is the first failure of the outage, the one to log.
func (p *pauseState) start() (first bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	first, p.logged = !p.logged, true
	p.until = time.Now().Add(lastGoodPause)
	return first
}

func (p *pauseState) clear() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.logged, p.until = false, time.Time{}
}

// markLastGood records the newest good minute of each meter in a stored batch: one statement per batch that holds
// 1-minute rows, none otherwise. It runs after the batch is committed, so a failure loses nothing of that batch, but
// while it waits it holds the flush loop. After a timeout or with the table missing it is skipped for lastGoodPause and
// only the first such failure is returned. A meter's value is put right only by a later batch with good data from it: a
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
	if len(buckets) == 0 || s.lastGood.active() {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, markLastGoodTimeout)
	defer cancel()
	_, err := s.pool.Exec(ctx, markLastGoodSQL, buckets, devices, keys, live)
	if err == nil {
		s.lastGood.clear()
		return nil
	}
	var pgErr *pgconn.PgError
	missing := errors.As(err, &pgErr) && pgErr.Code == undefinedTable
	if !missing && !errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return s.scrub(fmt.Errorf("store: last good reading: %w", err))
	}
	if !s.lastGood.start() {
		return nil
	}
	return s.scrub(fmt.Errorf("store: last good reading (update paused, tried again every %s): %w", lastGoodPause, err))
}
