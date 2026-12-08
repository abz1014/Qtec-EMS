-- Checkpoint F (counts): alarm counters
-- Method:  SQL-exact. Run it again at every change of alarm state (after `unit.ps1 13 off`, after the alarm
--          raises, after `unit.ps1 13 on`, after Acknowledge). The UI polls; allow one refresh (a few seconds).
-- UI:      Top bar H / M / L counters; Alarms > Active: summary line "N alarms" and its priority tiles
--          (same numbers as the top bar); Alarms > Unacknowledged: its count.
-- API:     GET /api/v1/alarms/counts?siteId=<site> -> { high, medium, low, info, unacked, shelved }
--          (countsSql in apps/api/src/app-db/alarm.repositories.ts).
-- Rule:    counted = (state = 'active' OR acknowledged_at IS NULL) AND NOT suppressed AND not shelved.
--          `info` is never part of H / M / L. The comm_loss alarm of the retired pm-01 was closed by the engine
--          at start-up (ack_note "closed at start-up"); a retired meter must not be in these numbers (M3).
--          Baseline on a fresh pass: the restored 4-day gap raises `data_health` (medium) alarms for mtr-10..13.
-- Read:    high, medium, low = the H / M / L counters; unacked = the Unacknowledged page count;
--          info and shelved are in the API response only.
SELECT count(*) FILTER (WHERE priority = 'high')   AS high,
       count(*) FILTER (WHERE priority = 'medium') AS medium,
       count(*) FILTER (WHERE priority = 'low')    AS low,
       count(*) FILTER (WHERE priority = 'info')   AS info,
       count(*) FILTER (WHERE acknowledged_at IS NULL) AS unacked,
       (SELECT count(*) FROM app.alarm s
         WHERE s.site_id = (SELECT id FROM site ORDER BY id LIMIT 1)
           AND (s.state = 'active' OR s.acknowledged_at IS NULL) AND NOT s.suppressed
           AND s.shelved_until > now())                 AS shelved
FROM app.alarm a
WHERE a.site_id = (SELECT id FROM site ORDER BY id LIMIT 1)
  AND (a.state = 'active' OR a.acknowledged_at IS NULL)
  AND NOT a.suppressed
  AND (a.shelved_until IS NULL OR a.shelved_until <= now());

-- Counted alarms by device and kind (to explain a counter).
SELECT priority, kind, coalesce(device_id, '-') AS device_id, state,
       (acknowledged_at IS NOT NULL) AS acked,
       to_char(started_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI:SS') AS started_pkt
FROM app.alarm
WHERE site_id = (SELECT id FROM site ORDER BY id LIMIT 1)
  AND (state = 'active' OR acknowledged_at IS NULL)
  AND NOT suppressed
  AND (shelved_until IS NULL OR shelved_until <= now())
ORDER BY array_position(ARRAY['high', 'medium', 'low', 'info'], priority), started_at DESC;
