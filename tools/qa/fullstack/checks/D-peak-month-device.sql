-- Checkpoint D: peak demand this month, device page
-- Method:  SQL-tolerance. Statement 1 should equal the API exactly (same table, same window); report a gap of
--          up to 0.5 kW as a note, more as a FINDING. The gap in the history (see DE-gap-baseline.sql) is a
--          baseline, not a defect.
-- UI:      Device page (for example Devices > mtr-11) > Energy & Demand > "Peak demand this month" (kW, sub-line
--          "at <date time>"), and "Month peak, share of contract MDI" (peak / 200 kW).
-- API:     GET /api/v1/devices/<id>/stats?keys=p_total&from=<month start, site time>&to=<now>
--          -> stats[0].max and stats[0].maxAt. It reads sample_1h (max) when the window is longer than 2 days,
--          sample_1m (max) when it is 2 days or shorter (STATS_MINUTE_SPAN_MS), buckets with n_good > 0; maxAt is
--          the minute found in sample_1m inside the peak hour.
-- Source:  CONFIRMED in code (features/diagrams/v2/device/tabs.tsx, EnergyDemandTab): the device page reads
--          p_total through /devices/:id/stats. It does NOT read p_dmd_present or p_dmd_peak. The draft query
--          (p_dmd_present first) answers a different widget: Statement 2 below, the cost MDI component and the
--          Demand / MDI gadget (DEMAND_KEYS, COST_DEMAND_KEYS). The two numbers can differ on a meter that
--          has a demand register; that is not a bug, but the tester must compare each with its own query.
-- Edit:    change `params.device_id` to the device on the page.
-- Read:    Statement 1: `peak_kw` and `peak_at` (PKT). Statement 2: `key`, `peak_kw` for the first key that has data.
--          Statement 3 (same page, "Peak demand today"): the highest p_total point of today, trend max.
WITH params AS (SELECT 'mtr-11'::text AS device_id),
w AS (
  SELECT date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi' AS f, now() AS t
),
tg AS (SELECT t.id, t.key FROM tag t, params p WHERE t.device_id = p.device_id AND t.key = 'p_total'),
cand AS (
  SELECT h.bucket, h.max, '1h'::text AS res FROM tg JOIN sample_1h h ON h.tag_id = tg.id, w
   WHERE (w.t - w.f) > interval '2 days' AND h.bucket >= date_trunc('hour', w.f) AND h.bucket < w.t AND h.n_good > 0
  UNION ALL
  SELECT m.bucket, m.max, '1m' FROM tg JOIN sample_1m m ON m.tag_id = tg.id, w
   WHERE (w.t - w.f) <= interval '2 days' AND m.bucket >= date_trunc('minute', w.f) AND m.bucket < w.t AND m.n_good > 0
)
SELECT (SELECT device_id FROM params) AS device_id,
       min(res) AS resolution,
       round(max(max)::numeric, 1) AS peak_kw,
       to_char((array_agg(bucket ORDER BY max DESC, bucket))[1] AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI') AS peak_hour_or_minute_pkt,
       round(100 * max(max)::numeric / NULLIF((SELECT (value->>'v')::numeric FROM app.site_setting WHERE key = 'contract_mdi_kw'), 0), 1) AS pct_of_mdi
FROM cand;

-- Statement 2: the demand source of the cost MDI component and the Demand / MDI gadget (first key with a row).
WITH params AS (SELECT 'mtr-11'::text AS device_id),
w AS (
  SELECT date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi' AS f
),
per_key AS (
  SELECT t.key, max(h.max) AS peak
  FROM tag t JOIN sample_1h h ON h.tag_id = t.id, params p, w
  WHERE t.device_id = p.device_id AND t.key IN ('p_dmd_present', 'p_dmd_peak', 'p_total')
    AND h.bucket >= w.f AND h.n_good > 0
  GROUP BY t.key
)
SELECT key, round(peak::numeric, 1) AS peak_kw
FROM per_key
ORDER BY array_position(ARRAY['p_dmd_present', 'p_dmd_peak', 'p_total'], key)
LIMIT 1;

-- Statement 3: "Peak demand today" on the same page: highest p_total point of today (trend `max`).
WITH params AS (SELECT 'mtr-11'::text AS device_id)
SELECT round(max(m.max)::numeric, 1) AS peak_today_kw,
       to_char((array_agg(m.bucket ORDER BY m.max DESC, m.bucket))[1] AT TIME ZONE 'Asia/Karachi', 'HH24:MI') AS at_pkt
FROM tag t JOIN sample_1m m ON m.tag_id = t.id, params p
WHERE t.device_id = p.device_id AND t.key = 'p_total'
  AND m.bucket >= date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi' AND m.n_good > 0;
