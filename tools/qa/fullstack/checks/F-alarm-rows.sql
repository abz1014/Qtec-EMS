-- Checkpoint F (rows): alarm pages and the comm_loss timing
-- Method:  SQL-exact for rows and states. Timing is measured, not asserted: started about 35-40 s after
--          `unit.ps1 13 off` (seeded rule: raise after 30 s plus collector and engine cycle), cleared about 13 s
--          after `unit.ps1 13 on` (clear delay 10 s). More than 1.5 x the expected value is a finding.
--          A SECOND comm_loss row for the same outage (the built-in 15 s rule) is a regression.
-- UI:      Alarms > Active / Unacknowledged / Alarm History (the "Period" select, default "Last 30 days") /
--          By Priority; Communications "!" marker; Alarms > Active "N alarms".
-- API:     GET /api/v1/alarms?view=active | unacked | recent (History and By Priority) &limit=100 [&from=<ISO>]
--          Row filters in buildAlarmWhere (apps/api/src/app-db/alarm.repositories.ts).
-- History period column: CONFIRMED in code. The period filters on COALESCE(last_pickup_at, started_at) >= from (and
--          the list is ordered by it), not on started_at and not on cleared_at. The UI sends `from` = now minus
--          24 h / 7 d / 30 d, or the start of the site week or month (features/alarms/v2/model.ts, historyFrom).
--          View `recent` excludes suppressed and shelved alarms but includes cleared and acknowledged ones.
--          "All available" sends NO `from`; the API then falls back to 24 hours for view `recent`
--          (RECENT_WINDOW_MS): see the FINDING note in the PR (API vs SQL: statement 3 `all_available` column).
-- Edit:    `params.period` in statement 3: 24 hours, 7 days, 30 days, or 'all'.
-- Read:    statement 1 = Active page rows; 2 = Unacknowledged page rows; 3 = History row count per period;
--          4 = comm_loss lifecycle; 5 = the audit trail (`alarm_transition`).

-- 1. Active page
SELECT to_char(coalesce(last_pickup_at, started_at) AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI:SS') AS pickup_pkt,
       priority, kind, coalesce(device_id, '-') AS device_id, state
FROM app.alarm
WHERE site_id = (SELECT id FROM site ORDER BY id LIMIT 1)
  AND state = 'active' AND NOT suppressed AND (shelved_until IS NULL OR shelved_until <= now())
ORDER BY coalesce(last_pickup_at, started_at) DESC, id DESC;

-- 2. Unacknowledged page
SELECT to_char(coalesce(last_pickup_at, started_at) AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI:SS') AS pickup_pkt,
       priority, kind, coalesce(device_id, '-') AS device_id, state
FROM app.alarm
WHERE site_id = (SELECT id FROM site ORDER BY id LIMIT 1)
  AND acknowledged_at IS NULL AND NOT suppressed AND (shelved_until IS NULL OR shelved_until <= now())
ORDER BY coalesce(last_pickup_at, started_at) DESC, id DESC;

-- 3. History page: rows per period (limit 100 per page in the UI; the count is capped at 100 on screen)
SELECT p.label,
       count(a.id) AS rows_in_period
FROM (VALUES ('Last 24 hours', now() - interval '24 hours'),
             ('Last 7 days',   now() - interval '7 days'),
             ('Last 30 days',  now() - interval '30 days'),
             ('This week',     date_trunc('week', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi'),
             ('This month',    date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi'),
             ('All available (API sends no from; the API then uses 24 hours)', now() - interval '24 hours'),
             ('All available (everything stored; what the label promises)', '-infinity'::timestamptz)
     ) AS p(label, f)
LEFT JOIN app.alarm a
       ON a.site_id = (SELECT id FROM site ORDER BY id LIMIT 1)
      AND NOT a.suppressed AND (a.shelved_until IS NULL OR a.shelved_until <= now())
      AND coalesce(a.last_pickup_at, a.started_at) >= p.f
GROUP BY p.label, p.f ORDER BY p.f DESC;

-- 4. comm_loss lifecycle (step 8-12)
SELECT to_char(started_at AT TIME ZONE 'Asia/Karachi', 'HH24:MI:SS.MS') AS started_pkt,
       to_char(cleared_at AT TIME ZONE 'Asia/Karachi', 'HH24:MI:SS.MS') AS cleared_pkt,
       state, priority, device_id, suppressed, (acknowledged_at IS NOT NULL) AS acked, acknowledged_by, ack_note
FROM app.alarm WHERE kind = 'comm_loss' ORDER BY started_at DESC LIMIT 5;

-- 5. audit trail
SELECT to_char(time AT TIME ZONE 'Asia/Karachi', 'HH24:MI:SS') AS time_pkt, kind, actor_name, note
FROM app.alarm_transition ORDER BY time DESC LIMIT 10;
