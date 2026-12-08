-- Checkpoint C: peak today (kW) and its share of the contract MDI
-- Method:  SQL-tolerance, 2 % or less (statement 1, one source meter such as the site Total).
--          Statement 2 (several source meters, for example `node_id` = 'area-loads') is API-only: the UI uses
--          the highest hourly AVERAGE of the sum (`peakDemand`), SQL here is indicative.
-- UI:      Live Load & Demand > Site Now > "Peak today vs contract MDI": kW, "N % of contract MDI 200 kW · at HH:MM".
-- API:     GET /api/v1/trends?series=dev:<device>:p_total&from=<site midnight>&to=<now>&maxPoints=1500
--          (the UI takes the highest point `max`), and GET /api/v1/sites/<site>/settings for contractMdiKw
--          (it comes from app.site_setting key contract_mdi_kw; "Contract MDI not set" when the row is missing).
-- Rules:   M1 (sel = site total), M2, M3.
-- Read:    `peak_kw` = the UI kW, `pct_of_mdi` = peak / MDI x 100 (1 decimal), `peak_at` = the clock time (PKT).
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
, bounds AS (
  SELECT date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi' AS d0,
         (SELECT (value->>'v')::numeric FROM app.site_setting WHERE key = 'contract_mdi_kw') AS mdi
),
peak AS (
  SELECT sel.device_id, m.max AS kw, m.bucket,
         row_number() OVER (PARTITION BY sel.device_id ORDER BY m.max DESC, m.bucket) AS rn
  FROM sel
  JOIN tag t ON t.device_id = sel.device_id AND t.key = 'p_total'
  JOIN sample_1m m ON m.tag_id = t.id
  CROSS JOIN bounds b
  WHERE m.bucket >= b.d0 AND m.n_good > 0
)
SELECT p.device_id,
       round(p.kw::numeric, 1)                                          AS peak_kw,
       b.mdi                                                             AS mdi_kw,
       round(100 * p.kw::numeric / NULLIF(b.mdi, 0), 1)                  AS pct_of_mdi,
       to_char(p.bucket AT TIME ZONE 'Asia/Karachi', 'HH24:MI')          AS peak_at
FROM peak p CROSS JOIN bounds b
WHERE p.rn = 1;

-- Statement 2: several source meters. Highest hourly average of the sum, only hours where every meter has data.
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
, bounds AS (
  SELECT date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi' AS d0
),
hours AS (
  SELECT m.bucket, sum(m.avg) AS kw, count(*) AS n_dev
  FROM sel
  JOIN tag t ON t.device_id = sel.device_id AND t.key = 'p_total'
  JOIN sample_1h m ON m.tag_id = t.id
  CROSS JOIN bounds b
  WHERE m.bucket >= b.d0 AND m.n_good > 0
  GROUP BY m.bucket
)
SELECT round(max(kw)::numeric, 1) AS indicative_multi_meter_peak_kw,
       (array_agg(to_char(bucket AT TIME ZONE 'Asia/Karachi', 'HH24:MI') ORDER BY kw DESC))[1] AS hour_start
FROM hours
WHERE n_dev = (SELECT count(*) FROM sel);
