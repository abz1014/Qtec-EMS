package pg

import (
	"context"
	"fmt"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

// markLastGoodSQL moves device_last_good (migration 0026, F-17) forward and never back, so late and out-of-order
// readings cannot rewind it. A bucket later than the database clock is left out (a meter clock running ahead must not
// hide a later outage). Devices are taken in one order so two writers cannot deadlock.
const markLastGoodSQL = `
INSERT INTO device_last_good AS g (device_id, last_good_at)
SELECT r.device_id, max(r.bucket)
  FROM unnest($1::timestamptz[], $2::text[], $3::text[]) AS r(bucket, device_id, key)
  JOIN tag t ON t.device_id = r.device_id AND t.key = r.key AND NOT t.is_counter
 WHERE r.bucket <= now()
 GROUP BY r.device_id
 ORDER BY r.device_id
ON CONFLICT (device_id) DO UPDATE SET last_good_at = EXCLUDED.last_good_at
 WHERE g.last_good_at < EXCLUDED.last_good_at`

// markLastGood records the newest good minute of each meter in a stored batch: one statement per batch that holds
// 1-minute rows, none otherwise. It runs after the batch is committed, so it can never cost a reading; if it fails the
// next batch with good data puts the value right.
func (s *Store) markLastGood(ctx context.Context, rows []model.Aggregate) error {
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
	if _, err := s.pool.Exec(ctx, markLastGoodSQL, buckets, devices, keys); err != nil {
		return s.scrub(fmt.Errorf("store: last good reading: %w", err))
	}
	return nil
}
