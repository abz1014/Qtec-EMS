-- Checkpoint B: energy today (kWh)
-- Method:  SQL-tolerance. The database can lag the UI by up to 5 minutes (the interval job runs every 5 min),
--          so the UI may be a few kWh higher. Rule of thumb: UI - SQL is 0 or positive and at most
--          (site kW x 5/60) kWh. A UI value BELOW the SQL value is not explained by lag.
--          The "+x % vs yesterday at the same time" line under the number is API-only (see the end of this file).
-- UI:      Live Load & Demand > Site Now > "Energy today" (kWh, 0 decimals).
-- API:     GET /api/v1/energy/nodes?deviceId=<sel devices>&tagKey=e_act_del&from=<site midnight>&to=<next midnight>&grain=hour
--          (the UI sums the hourly buckets of the selected devices). Uses the counter e_act_del (unit Wh) through
--          the SQL function ems_energy(tag_ids, from, to, grain).
-- Rules:   M1 (sel = site total), M2 (one device here, never an ancestor plus a descendant), M3 (no retired meter).
-- Read:    `kwh_today` = the UI value. `n_gap`, `n_reset` and `complete` explain a "partial" label.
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
)
SELECT string_agg(DISTINCT sel.device_id, ',')                            AS devices,
       round(sum(e.energy) / 1000.0, 1)                                    AS kwh_today,
       sum(e.n_ok) AS n_ok, sum(e.n_gap) AS n_gap, sum(e.n_reset) AS n_reset,
       bool_and(e.complete)                                                AS complete,
       max(e.ts)                                                           AS last_hour_bucket
FROM sel
JOIN tag t ON t.device_id = sel.device_id AND t.key = 'e_act_del'
CROSS JOIN bounds b
CROSS JOIN LATERAL ems_energy(ARRAY[t.id], b.d0, now(), 'hour') e;

-- Yesterday over the same clock span is API-only: the UI prorates the hourly buckets of yesterday up to the
-- current time (proratedTotal in features/dashboards/v2/gadgets/operations/model.ts). For orientation only, the
-- full yesterday total (the prorated figure must be at most this value):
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
SELECT round(sum(e.energy) / 1000.0, 1) AS kwh_yesterday_full_day
FROM sel
JOIN tag t ON t.device_id = sel.device_id AND t.key = 'e_act_del'
CROSS JOIN LATERAL ems_energy(
  ARRAY[t.id],
  (date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') - interval '1 day') AT TIME ZONE 'Asia/Karachi',
  date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi',
  'hour') e;
