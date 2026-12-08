-- Meter rule M2: never add an ancestor and its descendant
-- Method:  SQL-tolerance on kWh (DB lag as in B); the `kept` and `dropped` columns are SQL-exact.
-- UI:      M2 applies where picks are summed: Energy report sources (pick "Main Incomer" (mtr-10) and "HVAC
--          Plant" (mtr-11): the picker drops mtr-11, "already measured by the Total") and copied dashboard gadget
--          sources. New trend draws each pick as its own line and sums nothing, so M2 does not apply there.
-- API:     pruneNested / coveringTotalIds on the web (shared/hierarchy/resolveSources.ts, built on
--          totalNodeIdsCovering in packages/contracts/src/nodeEnergy.ts). GET /api/v1/cost?nodeIds=a,b applies
--          only the ancestor part (resolveCostDevices, "droppedIds"); the covering-Total part is on the web side,
--          so a direct /cost call with `incomer,m-11` adds both (see the PR note, a hardening item, not a UI defect).
-- Rule:    a picked node is dropped when (1) one of its ancestors is picked, or (2) a picked LIVE Total meter node
--          measures it: a Total under node N covers every other direct child of N and everything below them
--          (every ancestor of the node is checked); a Total never covers a sibling Total; of two live Totals under
--          one parent the first by (sort_order, id) covers the later one; a retired Total covers nothing.
-- Edit:    `params.picks` = the node ids picked in the UI. Default: the Total meter node 'incomer' (mtr-10) and
--          the meter node 'm-11' (mtr-11).
-- Read:    `kept` = the nodes that count; `dropped` shows who covered the rest. `kwh_correct` = the value to expect;
--          `kwh_naive_sum` = the double-counted value a bug would show (each pick read alone and added).
WITH RECURSIVE
params AS (
  SELECT ARRAY['incomer', 'm-11']::text[] AS picks,
         date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi' AS f, now() AS t
),
hn AS (
  SELECT n.id, n.parent_id, n.kind, n.is_total, n.sort_order, n.depth, n.device_id, n.path,
         (n.kind = 'meter' AND d.enabled IS TRUE) AS live_meter
  FROM app.hierarchy_node n LEFT JOIN device d ON d.id = n.device_id
  WHERE n.site_id = (SELECT id FROM site ORDER BY id LIMIT 1)
),
picked AS (SELECT hn.* FROM hn JOIN params p ON hn.id = ANY (p.picks)),
-- live Total nodes, ranked among their siblings (rank 1 = the one that counts)
live_totals AS (
  SELECT hn.*, row_number() OVER (PARTITION BY parent_id ORDER BY sort_order, id) AS rk
  FROM hn WHERE kind = 'meter' AND is_total AND live_meter
),
covered AS (
  SELECT x.id,
         -- (1) a picked ancestor
         (SELECT string_agg(DISTINCT y.id, ',') FROM picked y
           WHERE y.id <> x.id AND x.path LIKE y.path || '%') AS by_ancestor,
         -- (2) a picked live Total whose parent is an ancestor of x (a Total never covers a sibling Total),
         --     or an earlier live Total under the same parent (duplicate Total)
         (SELECT string_agg(DISTINCT y.id, ',') FROM picked y
            JOIN live_totals lt ON lt.id = y.id
            JOIN hn p ON p.id = lt.parent_id
           WHERE y.id <> x.id
             AND ((p.id <> x.id AND x.path LIKE p.path || '%'
                   AND NOT (x.kind = 'meter' AND x.is_total AND x.parent_id = lt.parent_id))
                  OR EXISTS (SELECT 1 FROM live_totals lx
                              WHERE lx.id = x.id AND lx.parent_id = lt.parent_id AND lt.rk < lx.rk))) AS by_total
  FROM picked x
),
kept AS (SELECT id FROM covered WHERE by_ancestor IS NULL AND by_total IS NULL),
own_total AS (
  SELECT DISTINCT ON (parent_id) parent_id, id AS total_id
  FROM hn WHERE kind = 'meter' AND is_total AND live_meter ORDER BY parent_id, sort_order, id
),
walk AS (  -- devices that measure each picked node (origin), same walk as `sel` in the other files
  SELECT id AS origin, id FROM picked
  UNION ALL
  SELECT w.origin, c.id FROM walk w JOIN hn c ON c.parent_id = w.id
  LEFT JOIN own_total ot ON ot.parent_id = w.id
  WHERE ot.total_id IS NULL OR c.id = ot.total_id
),
pick_dev AS (SELECT DISTINCT w.origin, hn.device_id FROM walk w JOIN hn ON hn.id = w.id WHERE hn.live_meter),
kwh AS (
  SELECT d.device_id,
         (SELECT sum(e.energy) / 1000.0 FROM tag t, params p, LATERAL ems_energy(ARRAY[t.id], p.f, p.t, 'hour') e
           WHERE t.device_id = d.device_id AND t.key = 'e_act_del') AS kwh
  FROM (SELECT DISTINCT device_id FROM pick_dev) d
)
SELECT (SELECT string_agg(id, ',' ORDER BY id) FROM kept)                                      AS kept,
       (SELECT coalesce(string_agg(id || ' <- ' || coalesce(by_ancestor, by_total), '; '), '-')
          FROM covered WHERE by_ancestor IS NOT NULL OR by_total IS NOT NULL)                   AS dropped,
       (SELECT string_agg(DISTINCT device_id, ',') FROM pick_dev WHERE origin IN (SELECT id FROM kept)) AS devices,
       round((SELECT sum(k.kwh) FROM kwh k
               WHERE k.device_id IN (SELECT device_id FROM pick_dev WHERE origin IN (SELECT id FROM kept)))::numeric, 1)
                                                                                                AS kwh_correct,
       round((SELECT sum(k.kwh) FROM pick_dev pd JOIN kwh k USING (device_id))::numeric, 1)    AS kwh_naive_sum;
