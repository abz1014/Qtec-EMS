-- soak_check.sql : post-run checks for the Phase 2a 8-hour soak test (T15 / T22).
-- Read-only: only SELECTs against the schema plus two TEMP tables (dropped at session end).
--
-- Usage (PowerShell, from D:\Qtec-EMS; the password comes from $env:PGPASSWORD):
--   psql -h localhost -U ems -d ems_dev -X -v ON_ERROR_STOP=1 `
--     -v run_start="2026-12-02 09:00:00+05" -v run_end="2026-12-02 17:00:00+05" `
--     -v modbus_out_start="2026-12-02 09:30:00+05" -v modbus_out_end="2026-12-02 09:35:00+05" `
--     -v pg_out_start="2026-12-02 10:00:00+05"     -v pg_out_end="2026-12-02 10:30:00+05" `
--     -v restart_start="2026-12-02 11:00:00+05"    -v restart_end="2026-12-02 11:01:00+05" `
--     -v reboot_start="2026-12-02 11:30:00+05"     -v reboot_end="2026-12-02 11:36:00+05" `
--     -f db/scripts/soak_check.sql
--
-- Variables (all optional; timestamps are anything timestamptz accepts, ISO with offset is safest):
--   run_start, run_end    analysis window. Default: -infinity / infinity (whole database).
--   slow_interval_s       counter poll interval in seconds. Default 60.
--   modbus_out_start/_end   Modbus Slave stopped (T+0:30).         Excluded from the gap check.
--   restart_start/_end      collector service restart (T+2:00).    Excluded from the gap check.
--   reboot_start/_end       PC reboot (T+2:30), stop to first poll. Excluded from the gap check.
--   extra_excl_start/_end   any additional window to exclude (e.g. a manual test that paused polling).
--   pg_out_start/_end       PostgreSQL stopped (T+1:00). NOT excluded from gaps (backfill must fill it);
--                           used only for the per-tag row count inside the outage.
-- A window that is not supplied is "empty" (1970-01-01 .. 1970-01-01) and excludes nothing.
--
-- Everything is a plain query; on an empty schema every result set has zero rows
-- (or, for the totals/summary blocks, zero counts).

\set ON_ERROR_STOP on
\pset pager off
\pset null '(null)'
SET timezone TO 'UTC';

-- ---------------------------------------------------------------- defaults
\if :{?run_start}
\else
  \set run_start '-infinity'
\endif
\if :{?run_end}
\else
  \set run_end 'infinity'
\endif
\if :{?slow_interval_s}
\else
  \set slow_interval_s 60
\endif
\if :{?modbus_out_start}
\else
  \set modbus_out_start '1970-01-01 00:00:00+00'
\endif
\if :{?modbus_out_end}
\else
  \set modbus_out_end '1970-01-01 00:00:00+00'
\endif
\if :{?pg_out_start}
\else
  \set pg_out_start '1970-01-01 00:00:00+00'
\endif
\if :{?pg_out_end}
\else
  \set pg_out_end '1970-01-01 00:00:00+00'
\endif
\if :{?restart_start}
\else
  \set restart_start '1970-01-01 00:00:00+00'
\endif
\if :{?restart_end}
\else
  \set restart_end '1970-01-01 00:00:00+00'
\endif
\if :{?reboot_start}
\else
  \set reboot_start '1970-01-01 00:00:00+00'
\endif
\if :{?reboot_end}
\else
  \set reboot_end '1970-01-01 00:00:00+00'
\endif
\if :{?extra_excl_start}
\else
  \set extra_excl_start '1970-01-01 00:00:00+00'
\endif
\if :{?extra_excl_end}
\else
  \set extra_excl_end '1970-01-01 00:00:00+00'
\endif

-- ---------------------------------------------------------------- parameter tables
DROP TABLE IF EXISTS pg_temp.soak_par;
CREATE TEMP TABLE soak_par AS
SELECT :'run_start'::timestamptz  AS run_start,
       :'run_end'::timestamptz    AS run_end,
       :slow_interval_s::numeric  AS slow_s,
       make_interval(secs => 1.5 * :slow_interval_s::numeric) AS gap_limit;

DROP TABLE IF EXISTS pg_temp.soak_win;
CREATE TEMP TABLE soak_win AS
SELECT * FROM (VALUES
  ('modbus_out', :'modbus_out_start'::timestamptz, :'modbus_out_end'::timestamptz, true),
  ('restart',    :'restart_start'::timestamptz,    :'restart_end'::timestamptz,    true),
  ('reboot',     :'reboot_start'::timestamptz,     :'reboot_end'::timestamptz,     true),
  ('extra',      :'extra_excl_start'::timestamptz, :'extra_excl_end'::timestamptz, true),
  ('pg_out',     :'pg_out_start'::timestamptz,     :'pg_out_end'::timestamptz,     false)
) AS w(name, w_start, w_end, excluded);

\echo
\echo '=== 0. Parameters in effect ==='
SELECT run_start, run_end, slow_s AS slow_interval_s, gap_limit FROM soak_par;
SELECT name, w_start, w_end, excluded AS excluded_from_gap_check FROM soak_win ORDER BY w_start;

\echo
\echo '=== 0b. Inventory: tags per device (expect 28 each: 27 register tags + pf_total_lead) ==='
SELECT d.id AS device, d.enabled, count(t.id) AS tags, count(*) FILTER (WHERE t.is_counter) AS counter_tags
FROM device d LEFT JOIN tag t ON t.device_id = d.id
GROUP BY d.id, d.enabled ORDER BY d.id;

-- ---------------------------------------------------------------- 1. gaps
\echo
\echo '=== 1. GAPS: counter_reading, consecutive rows apart by more than 1.5 x slow interval, not overlapping an excluded window (expect 0 rows) ==='
-- Any quality counts as "present": a comm_fail row (NULL value) is still a row, so a Modbus outage alone is not a gap.
-- A gap [prev, time] overlaps a window when prev < w_end AND time > w_start.
WITH r AS (
  SELECT t.device_id, t.key AS tag, c.time,
         lag(c.time) OVER (PARTITION BY c.tag_id ORDER BY c.time) AS prev_time
  FROM counter_reading c
  JOIN tag t ON t.id = c.tag_id
  CROSS JOIN soak_par p
  WHERE c.time >= p.run_start AND c.time <= p.run_end
)
SELECT r.device_id AS device, r.tag, r.prev_time AS gap_from, r.time AS gap_to,
       round(extract(epoch FROM r.time - r.prev_time)::numeric, 1) AS gap_s
FROM r CROSS JOIN soak_par p
WHERE r.prev_time IS NOT NULL
  AND r.time - r.prev_time > p.gap_limit
  AND NOT EXISTS (SELECT 1 FROM soak_win w
                  WHERE w.excluded AND r.prev_time < w.w_end AND r.time > w.w_start)
ORDER BY r.device_id, r.tag, r.prev_time;

\echo
\echo '=== 1a. EXCLUDED gaps (informational): gaps that overlap a documented window, with the window that excuses them. Review: each should match a recorded disruption and be roughly as long as it ==='
WITH r AS (
  SELECT t.device_id, t.key AS tag, c.time,
         lag(c.time) OVER (PARTITION BY c.tag_id ORDER BY c.time) AS prev_time
  FROM counter_reading c
  JOIN tag t ON t.id = c.tag_id
  CROSS JOIN soak_par p
  WHERE c.time >= p.run_start AND c.time <= p.run_end
)
SELECT w.name AS excused_by, r.device_id AS device, r.tag, r.prev_time AS gap_from, r.time AS gap_to,
       round(extract(epoch FROM r.time - r.prev_time)::numeric, 1) AS gap_s
FROM r CROSS JOIN soak_par p
JOIN soak_win w ON w.excluded AND r.prev_time < w.w_end AND r.time > w.w_start
WHERE r.prev_time IS NOT NULL AND r.time - r.prev_time > p.gap_limit
ORDER BY w.name, r.device_id, r.tag, r.prev_time;

\echo
\echo '=== 1b. Edge coverage: first/last counter row per tag vs run window (informational; first_lag_s/last_lag_s should be <= 1.5 x slow interval when run_start/run_end are finite) ==='
SELECT t.device_id AS device, t.key AS tag, count(*) AS rows,
       min(c.time) AS first_row, max(c.time) AS last_row,
       CASE WHEN isfinite(p.run_start) THEN round(extract(epoch FROM min(c.time) - p.run_start)::numeric, 1) END AS first_lag_s,
       CASE WHEN isfinite(p.run_end)   THEN round(extract(epoch FROM p.run_end - max(c.time))::numeric, 1) END AS last_lag_s
FROM counter_reading c
JOIN tag t ON t.id = c.tag_id
CROSS JOIN soak_par p
WHERE c.time >= p.run_start AND c.time <= p.run_end
GROUP BY t.device_id, t.key, p.run_start, p.run_end
ORDER BY t.device_id, t.key;

-- ---------------------------------------------------------------- 2. duplicates
\echo
\echo '=== 2. DUPLICATES: count(*) vs count(DISTINCT time) per tag (expect 0 rows; the PK already forbids exact duplicates) ==='
SELECT 'counter_reading' AS tbl, t.device_id AS device, t.key AS tag,
       count(*) AS n_rows, count(DISTINCT c.time) AS n_distinct_times
FROM counter_reading c JOIN tag t ON t.id = c.tag_id CROSS JOIN soak_par p
WHERE c.time >= p.run_start AND c.time <= p.run_end
GROUP BY t.device_id, t.key
HAVING count(*) <> count(DISTINCT c.time)
UNION ALL
SELECT 'sample', t.device_id, t.key, count(*), count(DISTINCT s.time)
FROM sample s JOIN tag t ON t.id = s.tag_id CROSS JOIN soak_par p
WHERE s.time >= p.run_start AND s.time <= p.run_end
GROUP BY t.device_id, t.key
HAVING count(*) <> count(DISTINCT s.time)
ORDER BY 1, 2, 3;

\echo
\echo '=== 2b. NEAR-DUPLICATES: two rows of the same tag within 1 ms of each other (expect 0 rows; a replay with a shifted timestamp would show here) ==='
WITH x AS (
  SELECT 'counter_reading' AS tbl, tag_id, time,
         lag(time) OVER (PARTITION BY tag_id ORDER BY time) AS prev_time
  FROM counter_reading, soak_par p WHERE time >= p.run_start AND time <= p.run_end
  UNION ALL
  SELECT 'sample', tag_id, time,
         lag(time) OVER (PARTITION BY tag_id ORDER BY time)
  FROM sample, soak_par p WHERE time >= p.run_start AND time <= p.run_end
)
SELECT x.tbl, t.device_id AS device, t.key AS tag, x.prev_time, x.time,
       round(extract(epoch FROM x.time - x.prev_time) * 1000) AS delta_ms
FROM x JOIN tag t ON t.id = x.tag_id
WHERE x.prev_time IS NOT NULL AND x.time - x.prev_time <= interval '1 millisecond'
ORDER BY x.tbl, t.device_id, t.key, x.time;

\echo
\echo '=== 2c. Event duplicates: same (device, kind, time) under different ids (expect 0 rows) ==='
SELECT device_id AS device, kind, time, count(*) AS n
FROM event, soak_par p
WHERE time >= p.run_start AND time <= p.run_end
GROUP BY device_id, kind, time
HAVING count(*) > 1
ORDER BY time;

-- ---------------------------------------------------------------- 3. quality
\echo
\echo '=== 3. QUALITY SUMMARY per device / tag / quality (0 good, 2 comm_fail, 3 bad_value, 4 config_error) ==='
SELECT tbl, device, tag, quality, rows
FROM (
  SELECT 'counter_reading' AS tbl, t.device_id AS device, t.key AS tag, c.quality, count(*) AS rows
  FROM counter_reading c JOIN tag t ON t.id = c.tag_id CROSS JOIN soak_par p
  WHERE c.time >= p.run_start AND c.time <= p.run_end
  GROUP BY t.device_id, t.key, c.quality
  UNION ALL
  SELECT 'sample', t.device_id, t.key, s.quality, count(*)
  FROM sample s JOIN tag t ON t.id = s.tag_id CROSS JOIN soak_par p
  WHERE s.time >= p.run_start AND s.time <= p.run_end
  GROUP BY t.device_id, t.key, s.quality
) q
ORDER BY tbl, device, tag, quality;

\echo
\echo '=== 3b. Quality totals per device (comm_fail rows should exist only around the Modbus outage; bad_value/config_error should be 0 unless a test injected them) ==='
SELECT t.device_id AS device,
       count(*) FILTER (WHERE q.quality = 0) AS good,
       count(*) FILTER (WHERE q.quality = 2) AS comm_fail,
       count(*) FILTER (WHERE q.quality = 3) AS bad_value,
       count(*) FILTER (WHERE q.quality = 4) AS config_error,
       min(q.time) FILTER (WHERE q.quality = 2) AS first_comm_fail_row,
       max(q.time) FILTER (WHERE q.quality = 2) AS last_comm_fail_row
FROM (
  SELECT tag_id, time, quality FROM counter_reading
  UNION ALL
  SELECT tag_id, time, quality FROM sample
) q
JOIN tag t ON t.id = q.tag_id CROSS JOIN soak_par p
WHERE q.time >= p.run_start AND q.time <= p.run_end
GROUP BY t.device_id
ORDER BY t.device_id;

\echo
\echo '=== 3c. comm_fail rows OUTSIDE the Modbus outage window (+/- 2 x slow interval) (expect 0 rows during an otherwise healthy run) ==='
SELECT t.device_id AS device, count(*) AS rows, min(q.time) AS first_row, max(q.time) AS last_row
FROM (
  SELECT tag_id, time, quality FROM counter_reading WHERE quality = 2
  UNION ALL
  SELECT tag_id, time, quality FROM sample WHERE quality = 2
) q
JOIN tag t ON t.id = q.tag_id CROSS JOIN soak_par p
JOIN soak_win w ON w.name = 'modbus_out'
WHERE q.time >= p.run_start AND q.time <= p.run_end
  AND NOT (q.time >= w.w_start - make_interval(secs => 2 * p.slow_s)
       AND q.time <= w.w_end   + make_interval(secs => 2 * p.slow_s))
GROUP BY t.device_id
ORDER BY t.device_id;

-- ---------------------------------------------------------------- 4. events
\echo
\echo '=== 4. EVENTS in run window, oldest first ==='
SELECT e.time, e.kind, coalesce(e.device_id, '(service)') AS device, e.detail::text AS detail
FROM event e CROSS JOIN soak_par p
WHERE e.time >= p.run_start AND e.time <= p.run_end
ORDER BY e.time, e.kind, e.device_id;

\echo
\echo '=== 4b. Event counts per kind / device ==='
SELECT e.kind, coalesce(e.device_id, '(service)') AS device, count(*) AS n,
       min(e.time) AS first_event, max(e.time) AS last_event
FROM event e CROSS JOIN soak_par p
WHERE e.time >= p.run_start AND e.time <= p.run_end
GROUP BY e.kind, e.device_id
ORDER BY e.kind, e.device_id;

\echo
\echo '=== 4c. Modbus outage response per device: first comm_fail after outage start, first comm_restored after outage end (needs modbus_out_* vars; empty otherwise) ==='
-- Expectation: comm_fail delay <= one fast cycle + retry budget (see soak doc for the configured numbers),
-- comm_restored delay small, and no second comm_fail inside the window (n_comm_fail_in_window = 1).
SELECT d.id AS device, w.w_start AS outage_start,
       f.time AS first_comm_fail,
       round(extract(epoch FROM f.time - w.w_start)::numeric, 1) AS fail_delay_s,
       n.cnt  AS n_comm_fail_in_window,
       r.time AS first_comm_restored,
       round(extract(epoch FROM r.time - w.w_end)::numeric, 1) AS restore_delay_s
FROM device d
JOIN soak_win w ON w.name = 'modbus_out' AND w.w_start > timestamptz '1971-01-01'
LEFT JOIN LATERAL (SELECT min(e.time) AS time FROM event e
                   WHERE e.device_id = d.id AND e.kind = 'comm_fail' AND e.time >= w.w_start) f ON true
LEFT JOIN LATERAL (SELECT count(*) AS cnt FROM event e
                   WHERE e.device_id = d.id AND e.kind = 'comm_fail' AND e.time >= w.w_start AND e.time <= w.w_end) n ON true
LEFT JOIN LATERAL (SELECT min(e.time) AS time FROM event e
                   WHERE e.device_id = d.id AND e.kind = 'comm_restored' AND e.time >= w.w_end) r ON true
WHERE d.enabled
ORDER BY d.id;

\echo
\echo '=== 4d. comm_fail / comm_restored pairing per device (expect equal counts, each comm_fail followed by one comm_restored) ==='
SELECT e.device_id AS device,
       count(*) FILTER (WHERE e.kind = 'comm_fail')     AS comm_fail,
       count(*) FILTER (WHERE e.kind = 'comm_restored') AS comm_restored
FROM event e CROSS JOIN soak_par p
WHERE e.kind IN ('comm_fail', 'comm_restored') AND e.time >= p.run_start AND e.time <= p.run_end
GROUP BY e.device_id
ORDER BY e.device_id;

\echo
\echo '=== 4e. Service lifecycle events: expect service_start/service_stop pairs around the restart and the reboot ==='
SELECT e.time, e.kind, e.detail::text AS detail
FROM event e CROSS JOIN soak_par p
WHERE e.kind IN ('service_start', 'service_stop', 'clock_jump', 'buffer_eviction')
  AND e.time >= p.run_start AND e.time <= p.run_end
ORDER BY e.time;

-- ---------------------------------------------------------------- 5. monotonicity
\echo
\echo '=== 5. COUNTER MONOTONICITY: decreases between consecutive GOOD readings. explained = a counter_reset event exists for that device+tag around the step. Expect 0 rows with explained = false ==='
WITH g AS (
  SELECT t.device_id, t.key AS tag, c.time, c.value,
         lag(c.value) OVER w AS prev_value,
         lag(c.time)  OVER w AS prev_time
  FROM counter_reading c
  JOIN tag t ON t.id = c.tag_id
  CROSS JOIN soak_par p
  WHERE c.quality = 0 AND c.value IS NOT NULL
    AND c.time >= p.run_start AND c.time <= p.run_end
  WINDOW w AS (PARTITION BY c.tag_id ORDER BY c.time)
)
SELECT g.device_id AS device, g.tag, g.prev_time, g.prev_value, g.time, g.value,
       EXISTS (SELECT 1 FROM event e
               WHERE e.kind = 'counter_reset' AND e.device_id = g.device_id
                 AND e.detail ->> 'tag' = g.tag
                 AND e.time >= g.prev_time - interval '1 second'
                 AND e.time <= g.time + interval '1 second') AS explained
FROM g
WHERE g.value < g.prev_value
ORDER BY explained, g.device_id, g.tag, g.time;

-- ---------------------------------------------------------------- 6. totals
\echo
\echo '=== 6. TOTALS: rows per table in the run window (compare with ems_rows_enqueued_total, see soak doc section 7) ==='
SELECT 'counter_reading' AS tbl, count(*) AS rows, min(time) AS first_time, max(time) AS last_time
FROM counter_reading, soak_par p WHERE time >= p.run_start AND time <= p.run_end
UNION ALL
SELECT 'sample', count(*), min(time), max(time)
FROM sample, soak_par p WHERE time >= p.run_start AND time <= p.run_end
UNION ALL
SELECT 'event', count(*), min(time), max(time)
FROM event, soak_par p WHERE time >= p.run_start AND time <= p.run_end
ORDER BY 1;

\echo
\echo '=== 6b. counter_reading rows per PROCESS LIFETIME (segment = service_start to the next service_start). Compare each segment with the ems_rows_enqueued_total{table="counter_reading"} captured just before that process stopped ==='
WITH starts AS (
  SELECT e.time AS seg_start,
         lead(e.time) OVER (ORDER BY e.time) AS seg_end
  FROM event e CROSS JOIN soak_par p
  WHERE e.kind = 'service_start' AND e.time >= p.run_start AND e.time <= p.run_end
)
SELECT row_number() OVER (ORDER BY s.seg_start) AS segment,
       s.seg_start, s.seg_end,
       (SELECT count(*) FROM counter_reading c
         WHERE c.time >= s.seg_start AND (s.seg_end IS NULL OR c.time < s.seg_end)) AS counter_reading_rows,
       (SELECT count(*) FROM sample c
         WHERE c.time >= s.seg_start AND (s.seg_end IS NULL OR c.time < s.seg_end)) AS sample_rows,
       (SELECT count(*) FROM event c
         WHERE c.time >= s.seg_start AND (s.seg_end IS NULL OR c.time < s.seg_end)) AS event_rows
FROM starts s
ORDER BY s.seg_start;

\echo
\echo '=== 6c. Rows inside the PostgreSQL outage window (backfilled): counter rows per tag, expect about (outage length / slow interval) each, no gaps ==='
SELECT t.device_id AS device, t.key AS tag, count(*) AS rows,
       min(c.time) AS first_row, max(c.time) AS last_row,
       round(extract(epoch FROM w.w_end - w.w_start) / p.slow_s) AS expected_rows
FROM counter_reading c
JOIN tag t ON t.id = c.tag_id
CROSS JOIN soak_par p
JOIN soak_win w ON w.name = 'pg_out' AND w.w_start > timestamptz '1971-01-01'
WHERE c.time >= w.w_start AND c.time < w.w_end
GROUP BY t.device_id, t.key, w.w_start, w.w_end, p.slow_s
ORDER BY t.device_id, t.key;

\echo
\echo '=== 6d. Rows per hour (counter_reading): a quick look at rate stability across the run ==='
SELECT date_trunc('hour', c.time) AS hour, count(*) AS rows
FROM counter_reading c CROSS JOIN soak_par p
WHERE c.time >= p.run_start AND c.time <= p.run_end
GROUP BY 1 ORDER BY 1;

-- ---------------------------------------------------------------- 7. daily delta
\echo
\echo '=== 7. DELTA per counter tag over the run: last good - first good value (Wh). Static Modbus Slave values give 0; emssim ramps give > 0 ==='
SELECT t.device_id AS device, t.key AS tag,
       count(*) AS good_rows,
       min(c.time) AS first_good, max(c.time) AS last_good,
       (array_agg(c.value ORDER BY c.time ASC))[1]  AS first_value,
       (array_agg(c.value ORDER BY c.time DESC))[1] AS last_value,
       (array_agg(c.value ORDER BY c.time DESC))[1] - (array_agg(c.value ORDER BY c.time ASC))[1] AS delta
FROM counter_reading c
JOIN tag t ON t.id = c.tag_id
CROSS JOIN soak_par p
WHERE c.quality = 0 AND c.value IS NOT NULL
  AND c.time >= p.run_start AND c.time <= p.run_end
GROUP BY t.device_id, t.key
ORDER BY t.device_id, t.key;

-- ---------------------------------------------------------------- 8. decode evidence
\echo
\echo '=== 8. DECODE SNAPSHOT: latest GOOD analog value per tag (compare with the Modbus Slave cells; 27 register tags + pf_total_lead per device) ==='
SELECT DISTINCT ON (t.device_id, t.key)
       t.device_id AS device, t.key AS tag, t.unit, s.time, s.value
FROM sample s
JOIN tag t ON t.id = s.tag_id CROSS JOIN soak_par p
WHERE s.quality = 0 AND s.time >= p.run_start AND s.time <= p.run_end
ORDER BY t.device_id, t.key, s.time DESC;

\echo
\echo '=== 8b. Tags with NO good analog sample in the window (expect 0 rows for enabled devices; counters are checked in 7) ==='
SELECT t.device_id AS device, t.key AS tag
FROM tag t JOIN device d ON d.id = t.device_id AND d.enabled
CROSS JOIN soak_par p
WHERE NOT t.is_counter
  AND NOT EXISTS (SELECT 1 FROM sample s
                  WHERE s.tag_id = t.id AND s.quality = 0
                    AND s.time >= p.run_start AND s.time <= p.run_end)
ORDER BY t.device_id, t.key;

\echo
\echo '=== 8c. Power factor evidence: distinct good values of pf_total and pf_total_lead with first/last time (lag sample = pf 0.92 / lead 0; lead sample = pf 0.95 / lead 1; see soak doc for the encoding) ==='
SELECT t.device_id AS device, t.key AS tag, round(s.value::numeric, 4) AS value,
       count(*) AS rows, min(s.time) AS first_seen, max(s.time) AS last_seen
FROM sample s
JOIN tag t ON t.id = s.tag_id CROSS JOIN soak_par p
WHERE t.key IN ('pf_total', 'pf_total_lead') AND s.quality = 0
  AND s.time >= p.run_start AND s.time <= p.run_end
GROUP BY t.device_id, t.key, round(s.value::numeric, 4)
ORDER BY t.device_id, t.key, first_seen;

\echo
\echo '=== 8d. block_split evidence: split events per device and the analog tags that were NOT good in the 5 minutes after each split (expect 0 rows in the second result) ==='
SELECT e.device_id AS device, count(*) AS block_split_events, min(e.time) AS first_split, max(e.time) AS last_split
FROM event e CROSS JOIN soak_par p
WHERE e.kind = 'block_split' AND e.time >= p.run_start AND e.time <= p.run_end
GROUP BY e.device_id ORDER BY e.device_id;

SELECT t.device_id AS device, t.key AS tag, s.time, s.quality
FROM event e
JOIN tag t ON t.device_id = e.device_id
JOIN sample s ON s.tag_id = t.id
 AND s.time >= e.time + interval '65 seconds' AND s.time <= e.time + interval '5 minutes'
CROSS JOIN soak_par p
WHERE e.kind = 'block_split' AND e.time >= p.run_start AND e.time <= p.run_end
  AND s.quality <> 0
ORDER BY t.device_id, t.key, s.time;

-- ---------------------------------------------------------------- 9. sample_1m (Phase 3)
-- Guarded: only runs when the table exists, so the script still works on a Phase 2 schema.
SELECT to_regclass('sample_1m') IS NOT NULL AS has_sample_1m \gset
\if :has_sample_1m
\echo
\echo '=== 9. sample_1m: aggregate rows per device per hour (expect about 60 x analog tags per device per full hour; the first minute after a start is skipped, the last partial minute is flushed at stop) ==='
SELECT t.device_id AS device, date_trunc('hour', m.bucket) AS hour,
       count(*) AS rows, count(DISTINCT m.bucket) AS minutes, count(DISTINCT m.tag_id) AS tags
FROM sample_1m m JOIN tag t ON t.id = m.tag_id CROSS JOIN soak_par p
WHERE m.bucket >= p.run_start AND m.bucket <= p.run_end
GROUP BY t.device_id, date_trunc('hour', m.bucket)
ORDER BY t.device_id, hour;

\echo
\echo '=== 9b. sample_1m: n_good distribution per tag class (fast tags ~ 60 / fast interval, slow tags ~ 60 / slow interval; low n_good marks outages or partial minutes) ==='
SELECT t.key AS tag, count(*) AS rows, min(m.n_good) AS min_n_good,
       percentile_disc(0.5) WITHIN GROUP (ORDER BY m.n_good) AS median_n_good,
       max(m.n_good) AS max_n_good,
       count(*) FILTER (WHERE m.n_good < m.n_total) AS minutes_with_bad_reads
FROM sample_1m m JOIN tag t ON t.id = m.tag_id CROSS JOIN soak_par p
WHERE m.bucket >= p.run_start AND m.bucket <= p.run_end
GROUP BY t.key
ORDER BY t.key;

\echo
\echo '=== 9c. sample_1m: quality summary per device (0 good, 2 comm_fail, 3 bad_value, 4 config_error; comm_fail minutes should only appear around the Modbus outage) ==='
SELECT t.device_id AS device,
       count(*) FILTER (WHERE m.quality = 0) AS good_minutes,
       count(*) FILTER (WHERE m.quality = 2) AS comm_fail_minutes,
       count(*) FILTER (WHERE m.quality = 3) AS bad_value_minutes,
       count(*) FILTER (WHERE m.quality = 4) AS config_error_minutes,
       sum(m.n_good) AS n_good, sum(m.n_total) AS n_total
FROM sample_1m m JOIN tag t ON t.id = m.tag_id CROSS JOIN soak_par p
WHERE m.bucket >= p.run_start AND m.bucket <= p.run_end
GROUP BY t.device_id
ORDER BY t.device_id;

\echo
\echo '=== 9d. sample_1m: counter tags must never be aggregated (expect 0 rows) ==='
SELECT t.device_id AS device, t.key AS tag, count(*) AS rows
FROM sample_1m m JOIN tag t ON t.id = m.tag_id
WHERE t.is_counter
GROUP BY t.device_id, t.key
ORDER BY t.device_id, t.key;
\endif

-- ---------------------------------------------------------------- 10. energy_1m (Phase 3)
SELECT to_regclass('energy_1m') IS NOT NULL AS has_energy_1m \gset
\if :has_energy_1m
\echo
\echo '=== 10. energy_1m: interval status counts per device (0 ok, 1 gap, 2 reset, 3 rollover; run ems_compute_energy over the run window first, the jobs may not have caught up) ==='
SELECT t.device_id AS device,
       count(*) FILTER (WHERE e.status = 0) AS ok,
       count(*) FILTER (WHERE e.status = 1) AS gap,
       count(*) FILTER (WHERE e.status = 2) AS reset,
       count(*) FILTER (WHERE e.status = 3) AS rollover,
       sum(e.delta) AS energy_wh
FROM energy_1m e JOIN tag t ON t.id = e.tag_id CROSS JOIN soak_par p
WHERE e.bucket >= p.run_start AND e.bucket <= p.run_end
GROUP BY t.device_id
ORDER BY t.device_id;

\echo
\echo '=== 10b. energy_1m: reset intervals (status 2) and whether a counter_reset event explains each. Expect explained = true for every row ==='
SELECT t.device_id AS device, t.key AS tag, e.bucket, e.prev_value, e.cur_value,
       EXISTS (SELECT 1 FROM event ev
               WHERE ev.kind = 'counter_reset' AND ev.device_id = t.device_id
                 AND ev.detail ->> 'tag' = t.key
                 AND ev.time >= e.prev_time - interval '1 second'
                 AND ev.time <= e.cur_time + interval '1 second') AS explained
FROM energy_1m e JOIN tag t ON t.id = e.tag_id CROSS JOIN soak_par p
WHERE e.status = 2 AND e.bucket >= p.run_start AND e.bucket <= p.run_end
ORDER BY explained, t.device_id, t.key, e.bucket;

\echo
\echo '=== 10c. energy_1m: gap rows (status 1) per device; since migration 0021 a spread gap has one row per minute, so gap_intervals counts estimated minutes; each should match a documented disruption (informational) ==='
SELECT t.device_id AS device, count(*) AS gap_intervals, sum(e.span_minutes) AS minutes_covered,
       min(e.bucket) AS first_gap, max(e.bucket) AS last_gap
FROM energy_1m e JOIN tag t ON t.id = e.tag_id CROSS JOIN soak_par p
WHERE e.status = 1 AND e.bucket >= p.run_start AND e.bucket <= p.run_end
GROUP BY t.device_id
ORDER BY t.device_id;
\endif

\echo
\echo '=== END soak_check ==='
