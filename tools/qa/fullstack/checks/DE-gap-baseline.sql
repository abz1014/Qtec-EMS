-- Checkpoints D and E: the history gap baseline
-- Method:  SQL-exact (a description of the data, nothing to compare in the UI). Run it once at the start of a pass
--          and write the numbers in the findings file, so a monthly peak or a month cost can be judged against them.
-- Why:     ems_demo holds samples from 2026-12-02 14:56 to 2026-12-04 12:13, then nothing until the X3.Q collector
--          starts (2026-12-08 17:35 on pass 0). Every monthly or "last 7 days" figure is therefore SHORT HISTORY:
--          compare it with the API and with SQL, never with a full period. A "partial" label inside the gap is
--          expected, not a finding.
-- UI:      Device page > Energy & Demand (this month); Energy - Cost Comparison > Total Energy Cost; Plant Summary >
--          Energy Cost Breakdown; Setup > Tariff > "Cost for last month".
-- API:     GET /api/v1/energy/nodes (n_gap, complete per bucket), GET /api/v1/devices/<id>/stats, GET /api/v1/cost.
--          The month energy comes from ems_energy(); `n_gap` is the number of gap minutes it found and `complete`
--          is false when any are missing.
-- Statements: 1 the largest gaps of the site Total; 2 coverage per day; 3 month energy and completeness;
--          4 where the month peak sits relative to the gap.
-- sel: the devices that measure the node as a whole (default: the site node, i.e. an empty selection).
-- Same rule as makeNodeLayout / incomerDeviceIds in packages/contracts/src/nodeEnergy.ts, written as a walk:
--   a node with its own live Total meter (first live Total child by sort_order, id) is that Total, nothing below it
--   is read; otherwise it is the union of its children, supply and transformer levels looked through;
--   a retired meter (device.enabled = false) is never returned. Edit node_id to resolve another node.
WITH RECURSIVE
params AS (SELECT NULL::text AS node_id),
hn AS (
  SELECT n.id, n.parent_id, n.kind, n.is_total, n.sort_order, n.depth, n.device_id,
         (n.kind = 'meter' AND d.enabled IS TRUE) AS live_meter
  FROM app.hierarchy_node n
  LEFT JOIN device d ON d.id = n.device_id
  WHERE n.site_id = (SELECT id FROM site ORDER BY id LIMIT 1)
),
own_total AS (
  SELECT DISTINCT ON (parent_id) parent_id, id AS total_id
  FROM hn WHERE kind = 'meter' AND is_total AND live_meter
  ORDER BY parent_id, sort_order, id
),
walk AS (
  SELECT id FROM hn
  WHERE id = COALESCE((SELECT node_id FROM params),
                      (SELECT id FROM hn WHERE kind = 'site' ORDER BY depth, sort_order, id LIMIT 1))
  UNION ALL
  SELECT c.id FROM walk w
  JOIN hn c ON c.parent_id = w.id
  LEFT JOIN own_total ot ON ot.parent_id = w.id
  WHERE ot.total_id IS NULL OR c.id = ot.total_id
),
sel AS (SELECT DISTINCT hn.device_id FROM walk JOIN hn USING (id) WHERE hn.live_meter)
, tg AS (SELECT t.id, sel.device_id FROM sel JOIN tag t ON t.device_id = sel.device_id AND t.key = 'p_total'),
mins AS (
  SELECT tg.device_id, m.bucket,
         lag(m.bucket) OVER (PARTITION BY tg.device_id ORDER BY m.bucket) AS prev
  FROM tg JOIN sample_1m m ON m.tag_id = tg.id WHERE m.n_good > 0
)
SELECT device_id,
       to_char(prev   AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI') AS gap_from_pkt,
       to_char(bucket AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI') AS gap_to_pkt,
       round(extract(epoch FROM bucket - prev) / 3600.0, 1)               AS gap_hours
FROM mins
WHERE bucket - prev > interval '10 minutes'
ORDER BY bucket - prev DESC
LIMIT 5;

-- sel: the devices that measure the node as a whole (default: the site node, i.e. an empty selection).
-- Same rule as makeNodeLayout / incomerDeviceIds in packages/contracts/src/nodeEnergy.ts, written as a walk:
--   a node with its own live Total meter (first live Total child by sort_order, id) is that Total, nothing below it
--   is read; otherwise it is the union of its children, supply and transformer levels looked through;
--   a retired meter (device.enabled = false) is never returned. Edit node_id to resolve another node.
WITH RECURSIVE
params AS (SELECT NULL::text AS node_id),
hn AS (
  SELECT n.id, n.parent_id, n.kind, n.is_total, n.sort_order, n.depth, n.device_id,
         (n.kind = 'meter' AND d.enabled IS TRUE) AS live_meter
  FROM app.hierarchy_node n
  LEFT JOIN device d ON d.id = n.device_id
  WHERE n.site_id = (SELECT id FROM site ORDER BY id LIMIT 1)
),
own_total AS (
  SELECT DISTINCT ON (parent_id) parent_id, id AS total_id
  FROM hn WHERE kind = 'meter' AND is_total AND live_meter
  ORDER BY parent_id, sort_order, id
),
walk AS (
  SELECT id FROM hn
  WHERE id = COALESCE((SELECT node_id FROM params),
                      (SELECT id FROM hn WHERE kind = 'site' ORDER BY depth, sort_order, id LIMIT 1))
  UNION ALL
  SELECT c.id FROM walk w
  JOIN hn c ON c.parent_id = w.id
  LEFT JOIN own_total ot ON ot.parent_id = w.id
  WHERE ot.total_id IS NULL OR c.id = ot.total_id
),
sel AS (SELECT DISTINCT hn.device_id FROM walk JOIN hn USING (id) WHERE hn.live_meter)
, tg AS (SELECT t.id, sel.device_id FROM sel JOIN tag t ON t.device_id = sel.device_id AND t.key = 'p_total')
SELECT tg.device_id,
       to_char(date_trunc('day', m.bucket AT TIME ZONE 'Asia/Karachi'), 'YYYY-MM-DD') AS day_pkt,
       count(*)                                                                         AS minutes_with_data,
       round(100.0 * count(*) / 1440, 1)                                                AS pct_of_day,
       to_char(min(m.bucket) AT TIME ZONE 'Asia/Karachi', 'HH24:MI')                    AS first_pkt,
       to_char(max(m.bucket) AT TIME ZONE 'Asia/Karachi', 'HH24:MI')                    AS last_pkt
FROM tg JOIN sample_1m m ON m.tag_id = tg.id WHERE m.n_good > 0
GROUP BY 1, 2 ORDER BY 1, 2;

-- Month energy (kWh) and its completeness. `complete` false and n_gap > 0 is the baseline.
-- sel: the devices that measure the node as a whole (default: the site node, i.e. an empty selection).
-- Same rule as makeNodeLayout / incomerDeviceIds in packages/contracts/src/nodeEnergy.ts, written as a walk:
--   a node with its own live Total meter (first live Total child by sort_order, id) is that Total, nothing below it
--   is read; otherwise it is the union of its children, supply and transformer levels looked through;
--   a retired meter (device.enabled = false) is never returned. Edit node_id to resolve another node.
WITH RECURSIVE
params AS (SELECT NULL::text AS node_id),
hn AS (
  SELECT n.id, n.parent_id, n.kind, n.is_total, n.sort_order, n.depth, n.device_id,
         (n.kind = 'meter' AND d.enabled IS TRUE) AS live_meter
  FROM app.hierarchy_node n
  LEFT JOIN device d ON d.id = n.device_id
  WHERE n.site_id = (SELECT id FROM site ORDER BY id LIMIT 1)
),
own_total AS (
  SELECT DISTINCT ON (parent_id) parent_id, id AS total_id
  FROM hn WHERE kind = 'meter' AND is_total AND live_meter
  ORDER BY parent_id, sort_order, id
),
walk AS (
  SELECT id FROM hn
  WHERE id = COALESCE((SELECT node_id FROM params),
                      (SELECT id FROM hn WHERE kind = 'site' ORDER BY depth, sort_order, id LIMIT 1))
  UNION ALL
  SELECT c.id FROM walk w
  JOIN hn c ON c.parent_id = w.id
  LEFT JOIN own_total ot ON ot.parent_id = w.id
  WHERE ot.total_id IS NULL OR c.id = ot.total_id
),
sel AS (SELECT DISTINCT hn.device_id FROM walk JOIN hn USING (id) WHERE hn.live_meter)
SELECT string_agg(DISTINCT sel.device_id, ',') AS devices,
       round(sum(e.energy) / 1000.0, 1)        AS kwh_month_to_date,
       sum(e.n_ok) AS n_ok, sum(e.n_gap) AS n_gap, sum(e.n_reset) AS n_reset,
       bool_and(e.complete)                    AS complete
FROM sel
JOIN tag t ON t.device_id = sel.device_id AND t.key = 'e_act_del'
CROSS JOIN LATERAL ems_energy(
  ARRAY[t.id],
  date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi', now(), 'hour') e;

-- Where is the month peak: before the gap, or after it? (demand register and p_total, site Total)
-- sel: the devices that measure the node as a whole (default: the site node, i.e. an empty selection).
-- Same rule as makeNodeLayout / incomerDeviceIds in packages/contracts/src/nodeEnergy.ts, written as a walk:
--   a node with its own live Total meter (first live Total child by sort_order, id) is that Total, nothing below it
--   is read; otherwise it is the union of its children, supply and transformer levels looked through;
--   a retired meter (device.enabled = false) is never returned. Edit node_id to resolve another node.
WITH RECURSIVE
params AS (SELECT NULL::text AS node_id),
hn AS (
  SELECT n.id, n.parent_id, n.kind, n.is_total, n.sort_order, n.depth, n.device_id,
         (n.kind = 'meter' AND d.enabled IS TRUE) AS live_meter
  FROM app.hierarchy_node n
  LEFT JOIN device d ON d.id = n.device_id
  WHERE n.site_id = (SELECT id FROM site ORDER BY id LIMIT 1)
),
own_total AS (
  SELECT DISTINCT ON (parent_id) parent_id, id AS total_id
  FROM hn WHERE kind = 'meter' AND is_total AND live_meter
  ORDER BY parent_id, sort_order, id
),
walk AS (
  SELECT id FROM hn
  WHERE id = COALESCE((SELECT node_id FROM params),
                      (SELECT id FROM hn WHERE kind = 'site' ORDER BY depth, sort_order, id LIMIT 1))
  UNION ALL
  SELECT c.id FROM walk w
  JOIN hn c ON c.parent_id = w.id
  LEFT JOIN own_total ot ON ot.parent_id = w.id
  WHERE ot.total_id IS NULL OR c.id = ot.total_id
),
sel AS (SELECT DISTINCT hn.device_id FROM walk JOIN hn USING (id) WHERE hn.live_meter)
SELECT t.key,
       round(max(h.max)::numeric, 1) AS month_peak_kw,
       to_char((array_agg(h.bucket ORDER BY h.max DESC, h.bucket))[1] AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI') AS peak_hour_pkt
FROM sel
JOIN tag t ON t.device_id = sel.device_id AND t.key IN ('p_dmd_present', 'p_dmd_peak', 'p_total')
JOIN sample_1h h ON h.tag_id = t.id
WHERE h.bucket >= date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi' AND h.n_good > 0
GROUP BY t.key ORDER BY t.key;
