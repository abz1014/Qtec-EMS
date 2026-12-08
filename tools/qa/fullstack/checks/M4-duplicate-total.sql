-- Meter rule M4: a duplicate live Total counts once
-- Method:  SQL-exact on devices and the Total ranking; SQL-tolerance on kWh and cost (DB lag as in B).
-- Load:    the variant hierarchy is `checks/M4-duplicate-total.hierarchy.json` (see checks/README.md). Log in as
--          x3q-engineer or x3q-admin: Setup > Hierarchy > Export JSON (keep the base file) > Import JSON > choose the
--          variant file > Import > Save. Afterwards restore the base: Import the exported base file and Save again,
--          or restore the first revision from the revision list. The hierarchy editor refuses two Totals under
--          one parent (`multiple_totals`), so the variant puts the second live Total (mtr-11) below a transformer,
--          where it measures that transformer and is a duplicate of the site Total for the plant.
-- UI:      Site Now "Energy today", Energy - Cost Comparison (empty selection = site total): the value equals the
--          Main Incomer (mtr-10) alone. "Transformer A" picked alone reads mtr-11 (its own Total). Picking
--          "Main Incomer" and "Transformer A Incomer" together counts the Main Incomer once (M2).
-- API:     GET /api/v1/hierarchy; GET /api/v1/cost without nodeIds; GET /api/v1/energy/nodes (nodes[].basis,
--          `total_meter`); the plan is planNodeEnergy / makeNodeLayout (packages/contracts/src/nodeEnergy.ts).
-- Rule:    two live Totals under one parent are duplicates of that node: the first by (sort_order, id) counts, the
--          later one is never a contributor (isDuplicateTotal); a node with its own Total is that Total and nothing
--          below is added again; supply / transformer levels are looked through.
-- Read:    statement 1: every live Total node, its rank among siblings and what it does (works on any hierarchy);
--          statement 2: the devices of the site and of each node, kWh counted against the naive sum of every live Total.
-- 1. live Total nodes
WITH hn AS (
  SELECT n.id, n.parent_id, n.kind, n.is_total, n.sort_order, n.device_id, n.path
  FROM app.hierarchy_node n JOIN device d ON d.id = n.device_id AND d.enabled
  WHERE n.site_id = (SELECT id FROM site ORDER BY id LIMIT 1) AND n.kind = 'meter' AND n.is_total
)
SELECT h.id AS total_node, h.device_id, h.parent_id AS measures_node,
       row_number() OVER (PARTITION BY h.parent_id ORDER BY h.sort_order, h.id) AS rank_under_parent,
       CASE WHEN row_number() OVER (PARTITION BY h.parent_id ORDER BY h.sort_order, h.id) > 1
            THEN 'duplicate: not counted'
            WHEN h.parent_id = (SELECT id FROM app.hierarchy_node WHERE kind = 'site' ORDER BY depth, sort_order, id LIMIT 1)
            THEN 'the site Total: counts'
            ELSE 'the Total of ' || h.parent_id || ' (counts for that node; covered when an ancestor Total exists)' END AS role
FROM hn h ORDER BY h.path;

-- 2. site and every non-meter node: devices counted and kWh, against the naive sum of all live Totals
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
, w AS (SELECT date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi' AS f, now() AS t),
tot_kwh AS (
  SELECT d.id AS device_id,
         (SELECT sum(e.energy) / 1000.0 FROM tag t, w, LATERAL ems_energy(ARRAY[t.id], w.f, w.t, 'hour') e
           WHERE t.device_id = d.id AND t.key = 'e_act_del') AS kwh
  FROM hn JOIN device d ON d.id = hn.device_id AND d.enabled WHERE hn.kind = 'meter' AND hn.is_total
)
SELECT (SELECT string_agg(device_id, ',' ORDER BY device_id) FROM sel)                    AS site_devices_counted,
       round((SELECT sum(kwh) FROM tot_kwh WHERE device_id IN (SELECT device_id FROM sel))::numeric, 1) AS kwh_site_expected,
       round((SELECT sum(kwh) FROM tot_kwh)::numeric, 1)                                  AS kwh_if_every_live_total_added;
