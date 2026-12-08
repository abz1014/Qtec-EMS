-- Meter rule M1: an empty selection is the site total
-- Method:  SQL-exact on devices (the list must be the site's own live Total), SQL-tolerance on kWh (the DB lags
--          the UI by up to 5 min; same rule as checkpoint B).
-- UI:      any gadget, trend or report with no sources picked (empty selection): Site Now, Energy today,
--          Energy - Cost Comparison, New trend. The source line reads "total meter" (not "sum of N meters").
-- API:     GET /api/v1/energy/nodes?deviceId=<sel>&tagKey=e_act_del&... and GET /api/v1/cost without nodeIds
--          (resolveCostDevices: "empty nodeIds = the site node"); the UI resolves an empty selection with the same
--          rule (shared/hierarchy/resolveSources.ts, collect).
-- Tie-break CONFIRMED in code: when the site has two live Totals, the one that counts is the first by
--          (sort_order, id) among the children of the site. `makeNodeLayout.totalMeter` takes `kids.find(...)`;
--          the children come from `getCurrent` ordered `depth, sort_order, id` (app-db/pg-app.repositories.ts) and
--          `layoutHierarchy` keeps sibling order by sortOrder, ties by array position (= id order). The draft
--          `DISTINCT ON ... ORDER BY site_id, sort_order, id` is the same rule. The hierarchy editor refuses two
--          Totals under one parent (`multiple_totals`), so a tie only arises from a retired Total or from
--          a direct database edit; M4 covers the case that can be saved (a second Total below a transformer).
-- Read:    `devices_in_selection` must be exactly the Total meter (mtr-10). `kwh_selected` = what the gadget shows
--          for an empty selection; `kwh_if_all_summed` is the WRONG number a bug would show (all live meters added).
--          `kwh_children_sum` is what the children of the site add up to (a breakdown, not the site value).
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
per_dev AS (
  SELECT d.id AS device_id, d.enabled,
         (SELECT sum(e.energy) / 1000.0
            FROM tag t, w, LATERAL ems_energy(ARRAY[t.id], w.f, w.t, 'hour') e
           WHERE t.device_id = d.id AND t.key = 'e_act_del') AS kwh
  FROM device d
)
SELECT (SELECT string_agg(device_id, ',' ORDER BY device_id) FROM sel)                       AS devices_in_selection,
       round((SELECT sum(kwh) FROM per_dev WHERE device_id IN (SELECT device_id FROM sel))::numeric, 1) AS kwh_selected,
       round((SELECT sum(kwh) FROM per_dev WHERE enabled)::numeric, 1)                       AS kwh_if_all_summed,
       round((SELECT sum(kwh) FROM per_dev WHERE enabled AND device_id NOT IN (SELECT device_id FROM sel))::numeric, 1)
                                                                                              AS kwh_children_sum;
