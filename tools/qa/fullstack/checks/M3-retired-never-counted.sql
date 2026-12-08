-- Meter rule M3: retired meters are never counted
-- Method:  SQL-exact on the device list; SQL-tolerance on kWh and cost (DB lag as in B).
-- Here:    pm-01 is retired (device.enabled = false) because the X3.Q collector does not list it, and it already
--          sits under the node `area-lab`. Its comm_loss alarm (active since 2026-12-03 in ems_demo) was closed by the
--          engine at start-up (see F).
-- UI:      Plant Summary and any gadget that lists areas: "Lab (example)" shows no meter and no energy;
--          Site Now / Energy today / Cost: pm-01 adds nothing. Picking `PM5500 Lab Meter` ALONE reads its own history
--          and cost with the retired note ("Retired meter: not counted in totals" when picked with others);
--          the cost gadget warns "meter pm-01 is retired; showing its own cost" (#202).
-- API:     GET /api/v1/hierarchy (retired: [...]), GET /api/v1/cost?nodeIds=area-lab and ?nodeIds=pm-01,
--          GET /api/v1/energy/nodes?deviceId=pm-01 ...
-- Rule:    `makeNodeLayout(nodes, retired)` skips a retired meter as a leaf and as a Total; a retired Total makes
--          the node fall back to what is below it. The only exception is a selection of exactly ONE retired meter.
-- Note:    in the restored demo data the e_act_del counter of pm-01 does not move, so its own energy is 0 and its
--          cost is the fixed charge only; the proof of M3 is the DEVICE LIST (statement 2), not a kWh difference.
--          ms-10 is also retired (the Modbus Slave meter) and sits in no hierarchy node.
-- Read:    statement 1: retired devices and where they sit; statement 2: what each node resolves to (area-lab must be
--          empty; site = mtr-10 only), and kWh with / without the retired meter.
-- 1. retired devices and their nodes
SELECT d.id AS device_id, d.enabled, n.id AS node_id, n.parent_id,
       (SELECT count(*) FROM sample s JOIN tag t ON t.id = s.tag_id WHERE t.device_id = d.id AND t.key = 'p_total') AS samples_stored
FROM device d LEFT JOIN app.hierarchy_node n ON n.device_id = d.id
WHERE NOT d.enabled ORDER BY d.id;

-- 2. what the nodes resolve to (change `params.node_id` to see another node: 'site', 'area-lab', 'area-loads')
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
, w AS (SELECT date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi' AS f, now() AS t)
SELECT coalesce((SELECT node_id FROM params), 'site (empty selection)') AS node,
       coalesce((SELECT string_agg(device_id, ',' ORDER BY device_id) FROM sel), '(no meters)') AS devices_counted,
       round((SELECT sum(e.energy) / 1000.0 FROM sel JOIN tag t ON t.device_id = sel.device_id AND t.key = 'e_act_del',
                     w, LATERAL ems_energy(ARRAY[t.id], w.f, w.t, 'hour') e)::numeric, 1) AS kwh_counted,
       round((SELECT sum(e.energy) / 1000.0 FROM device d JOIN tag t ON t.device_id = d.id AND t.key = 'e_act_del',
                     w, LATERAL ems_energy(ARRAY[t.id], w.f, w.t, 'hour') e
               WHERE NOT d.enabled)::numeric, 1)                                             AS kwh_of_retired_not_counted;

-- 3. the sole-selection exception: pm-01 picked alone shows its OWN history (kWh of the month so far).
--    Cost: only the fixed charge when the meter has no data in the period (API: offpeak 0, peak 0, fixed > 0).
WITH w AS (SELECT date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi' AS f, now() AS t)
SELECT 'pm-01' AS device_id,
       round((SELECT sum(e.energy) / 1000.0 FROM tag t, w, LATERAL ems_energy(ARRAY[t.id], w.f, w.t, 'hour') e
               WHERE t.device_id = 'pm-01' AND t.key = 'e_act_del')::numeric, 1) AS own_kwh_month_to_date;
