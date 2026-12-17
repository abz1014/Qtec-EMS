-- Checkpoint E: cost (PKR)
-- Method:  SQL-tolerance, 2 % or less on the total, and per component to the cent when the demand source matches.
--          The cost is short history (see DE-gap-baseline.sql); a month that is partly inside the gap is judged
--          against the API and SQL, never against a full month. "Last month" (November) has no data at all: the
--          API gives `No energy data` warnings and null components; SQL here gives NULL too.
--          The "cost MDI component" is API-only when the selection has several meters (sum of meter peaks, a
--          warning in the response); for one meter it is compared as below.
-- UI:      Energy - Cost Comparison > "Total Energy Cost"; Plant Summary > Energy Cost Breakdown;
--          Setup > Tariff > "Cost for last month" ("Not set" until a tariff is saved).
-- API:     GET /api/v1/cost?from=<ISO>&to=<ISO>&grain=total[&nodeIds=a,b]  (apps/api/src/cost/cost.service.ts,
--          cost.calc.ts). totals.offpeak / peak / mdi / fixed / total, offpeakKwh, peakKwh, mdiPeakKw.
--          Tariff: GET /api/v1/cost/tariff (stored under app.system_setting key tariff_doc as {"v": {...}}; the
--          draft query read the object without the "v" level).
-- Formula: offpeak = off-peak kWh x offPeakRatePerKwh; peak = peak kWh x peakRatePerKwh (peak = site hour inside
--          [startHour, endHour)); mdi = demand kW x mdiRatePerKw x frac; fixed = fixedChargePerMonth x frac;
--          frac = the share of the calendar month (site time) the period covers per month segment; each component
--          rounded to 2 decimals, total = sum of the rounded components. Demand kW = the first of p_dmd_present,
--          p_dmd_peak, p_total with a maximum over the segment (stats: sample_1m when the segment is 2 days or
--          shorter, else sample_1h), added over the selected meters.
-- Needs:   a saved tariff (Setup > Tariff). Without one the API returns configured:false and this query NULLs.
-- Edit:    `w.f` and `w.t` = the period of the widget subtitle (default: this month so far). `params.node_id`
--          in `sel` selects another node (empty = site). Energy hours before `f` are dropped like the API does.
-- Read:    one row: compare each column with totals.* of the API response.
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
, w AS (SELECT date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi' AS f,
               now() AS t),
-- version 1 (from the beginning) of app.tariff_version (migration 0019); the old setting row only when there is none
tf AS (SELECT COALESCE((SELECT rates FROM app.tariff_version WHERE effective_from IS NULL),
                       (SELECT value->'v' FROM app.system_setting WHERE key = 'tariff_doc')) AS j),
etag AS (SELECT t.id, sel.device_id FROM sel JOIN tag t ON t.device_id = sel.device_id AND t.key = 'e_act_del'),
hours AS (
  SELECT e.ts, sum(e.energy) / 1000.0 AS kwh
  FROM etag, w, LATERAL ems_energy(ARRAY[etag.id], w.f, w.t, 'hour') e
  WHERE e.ts >= w.f AND e.energy IS NOT NULL
  GROUP BY e.ts
),
cls AS (
  SELECT h.kwh,
         EXISTS (SELECT 1 FROM tf, jsonb_array_elements(tf.j->'peakWindows') pw
                  WHERE extract(hour FROM h.ts AT TIME ZONE 'Asia/Karachi') >= (pw->>'startHour')::int
                    AND extract(hour FROM h.ts AT TIME ZONE 'Asia/Karachi') <  (pw->>'endHour')::int) AS is_peak
  FROM hours h
),
months AS (
  SELECT ms AT TIME ZONE 'Asia/Karachi' AS s0, (ms + interval '1 month') AT TIME ZONE 'Asia/Karachi' AS e0
  FROM w, generate_series(date_trunc('month', w.f AT TIME ZONE 'Asia/Karachi'),
                          date_trunc('month', (w.t - interval '1 millisecond') AT TIME ZONE 'Asia/Karachi'),
                          interval '1 month') ms
),
segs AS (
  SELECT m.s0 AS month_start, greatest(w.f, m.s0) AS s, least(w.t, m.e0) AS e,
         extract(epoch FROM least(w.t, m.e0) - greatest(w.f, m.s0)) / extract(epoch FROM m.e0 - m.s0) AS frac
  FROM months m, w
),
dkey AS (  -- max per device, per segment, per demand key (the stats window rules)
  SELECT sg.month_start, tg.device_id, tg.key, max(x.mx) AS mx
  FROM segs sg
  JOIN (SELECT t.id, t.device_id, t.key FROM tag t JOIN sel ON sel.device_id = t.device_id
         WHERE t.key IN ('p_dmd_present', 'p_dmd_peak', 'p_total')) tg ON true
  JOIN LATERAL (
    SELECT max(h.max) AS mx FROM sample_1h h
     WHERE (sg.e - sg.s) > interval '2 days' AND h.tag_id = tg.id
       AND h.bucket >= date_trunc('hour', sg.s) AND h.bucket < sg.e AND h.n_good > 0
    UNION ALL
    SELECT max(m.max) FROM sample_1m m
     WHERE (sg.e - sg.s) <= interval '2 days' AND m.tag_id = tg.id
       AND m.bucket >= date_trunc('minute', sg.s) AND m.bucket < sg.e AND m.n_good > 0
  ) x ON true
  GROUP BY sg.month_start, tg.device_id, tg.key
),
dpick AS (  -- first key with a maximum, per device and segment
  SELECT DISTINCT ON (month_start, device_id) month_start, device_id, key, mx
  FROM dkey WHERE mx IS NOT NULL
  ORDER BY month_start, device_id, array_position(ARRAY['p_dmd_present', 'p_dmd_peak', 'p_total'], key)
),
seg_peak AS (SELECT month_start, sum(mx) AS kw FROM dpick GROUP BY month_start),
parts AS (
  SELECT (SELECT coalesce(sum(kwh) FILTER (WHERE is_peak), 0) FROM cls)     AS peak_kwh,
         (SELECT coalesce(sum(kwh) FILTER (WHERE NOT is_peak), 0) FROM cls) AS off_kwh,
         (SELECT count(*) FROM hours)                                       AS n_hours,
         (SELECT sum(sp.kw * sg.frac) FROM segs sg JOIN seg_peak sp USING (month_start)) AS kw_frac,
         (SELECT max(sp.kw) FROM seg_peak sp)                               AS mdi_peak_kw,
         (SELECT sum(sg.frac) FROM segs sg)                                 AS frac_sum
)
SELECT round(off_kwh::numeric, 3)  AS offpeak_kwh,
       round(peak_kwh::numeric, 3) AS peak_kwh,
       round(mdi_peak_kw::numeric, 1) AS mdi_peak_kw,
       round((off_kwh  * (tf.j->>'offPeakRatePerKwh')::numeric)::numeric, 2) AS offpeak_pkr,
       round((peak_kwh * (tf.j->>'peakRatePerKwh')::numeric)::numeric, 2)    AS peak_pkr,
       round((kw_frac * (tf.j->>'mdiRatePerKw')::numeric)::numeric, 2)       AS mdi_pkr,
       round((frac_sum * (tf.j->>'fixedChargePerMonth')::numeric)::numeric, 2) AS fixed_pkr,
       round((off_kwh * (tf.j->>'offPeakRatePerKwh')::numeric)::numeric, 2)
         + round((peak_kwh * (tf.j->>'peakRatePerKwh')::numeric)::numeric, 2)
         + coalesce(round((kw_frac * (tf.j->>'mdiRatePerKw')::numeric)::numeric, 2), 0)
         + round((frac_sum * (tf.j->>'fixedChargePerMonth')::numeric)::numeric, 2) AS total_pkr,
       n_hours
FROM parts, tf;
