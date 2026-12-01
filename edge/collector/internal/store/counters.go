package store

import (
	"context"
	"fmt"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
)

// LatestCounters returns, for every counter tag, the most recent good
// (quality 0, non-NULL) counter reading. It seeds quality.CounterTracker at
// startup. It uses one index probe per tag (primary key tag_id, time).
func (s *Store) LatestCounters(ctx context.Context) (map[quality.Key]int64, error) {
	rows, err := s.pool.Query(ctx, `
SELECT t.device_id, t.key, l.value::bigint
FROM tag t
CROSS JOIN LATERAL (
  SELECT c.value FROM counter_reading c
  WHERE c.tag_id = t.id AND c.quality = 0 AND c.value IS NOT NULL
  ORDER BY c.time DESC LIMIT 1
) l
WHERE t.is_counter`)
	if err != nil {
		return nil, s.scrub(fmt.Errorf("store: latest counters: %w", err))
	}
	defer rows.Close()
	out := map[quality.Key]int64{}
	for rows.Next() {
		var dev, key string
		var v int64
		if err := rows.Scan(&dev, &key, &v); err != nil {
			return nil, s.scrub(fmt.Errorf("store: latest counters scan: %w", err))
		}
		out[quality.Key{Device: dev, Tag: key}] = v
	}
	if err := rows.Err(); err != nil {
		return nil, s.scrub(fmt.Errorf("store: latest counters: %w", err))
	}
	return out, nil
}
