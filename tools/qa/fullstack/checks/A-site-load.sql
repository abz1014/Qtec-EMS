-- Checkpoint A: site load (kW)
-- Method:  SQL-exact while the load is steady (for example after `set-load.ps1 11 75` has settled);
--          SQL-tolerance while it moves: one sample (5 s), at most about 1 %.
-- UI:      Live Load & Demand > Site Now > "Live demand" (kW; the line under it is "N % of contract MDI (200 kW)").
-- API:     GET /api/v1/overview, merged with the live stream (GET /api/v1/live/stream, 5 s refresh). The UI adds
--          values.p_total.value of every source device that is `online` (last sample younger than
--          ONLINE_THRESHOLD_S = 20 s). One source offline: the tile shows a dash, never 0.
-- Rules:   M1 (an empty selection is the site total: `sel`), M3 (a retired meter is never counted).
-- Read:    `kw` = the UI value; `ui_shows` = what the tile prints (NULL = dash); `pct_of_mdi` = the sub-line.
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
, last AS (
  SELECT sel.device_id, s.time, s.value, s.quality
  FROM sel
  JOIN tag t ON t.device_id = sel.device_id AND t.key = 'p_total'
  JOIN LATERAL (SELECT time, value, quality FROM sample WHERE tag_id = t.id ORDER BY time DESC LIMIT 1) s ON true
)
SELECT string_agg(device_id, ',' ORDER BY device_id)                            AS devices,
       round(sum(value)::numeric, 1)                                            AS kw,
       round(max(extract(epoch FROM now() - time))::numeric, 1)                 AS oldest_age_s,
       CASE WHEN bool_and(quality = 0 AND now() - time < interval '20 seconds')
            THEN round(sum(value)::numeric, 0) END                              AS ui_shows,
       round(100 * sum(value)::numeric
             / NULLIF((SELECT (value->>'v')::numeric FROM app.site_setting WHERE key = 'contract_mdi_kw'), 0), 0)
                                                                                AS pct_of_mdi
FROM last;
