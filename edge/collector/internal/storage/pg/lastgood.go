package pg

import (
	"context"
	"fmt"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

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

// markLastGoodTimeout bounds the extra statement: a lock on device_last_good must never stop the writer.
const markLastGoodTimeout = 5 * time.Second

// markLastGood records the newest good minute of each meter in a stored batch: one statement per batch that holds
// 1-minute rows, none otherwise. It runs after the batch is committed, so it can never cost a reading; if it fails the
// next batch with good data puts the value right.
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
	if len(buckets) == 0 {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, markLastGoodTimeout)
	defer cancel()
	if _, err := s.pool.Exec(ctx, markLastGoodSQL, buckets, devices, keys, live); err != nil {
		return s.scrub(fmt.Errorf("store: last good reading: %w", err))
	}
	return nil
}
