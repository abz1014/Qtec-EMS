-- 0004_query_layer.up.sql : read-side query layer for trends and energy reports.
-- No BEGIN/COMMIT here: the applier wraps the file in a transaction.
--
-- ems_trend       picks sample_1m / sample_1h / sample_1d from the requested span.
-- ems_energy      hourly / daily / monthly energy with a completeness flag.
-- energy_daily_v  daily energy joined to tag and device, with kWh / kvarh columns.

CREATE FUNCTION ems_trend(
  p_tag_id     integer,
  p_from       timestamptz,
  p_to         timestamptz,
  p_max_points integer DEFAULT 2000)
RETURNS TABLE (ts timestamptz, avg double precision, min double precision,
               max double precision, n_good bigint, resolution text)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_secs numeric := extract(epoch FROM (p_to - p_from));
  v_max  numeric := greatest(coalesce(p_max_points, 2000), 1);
  v_res  text;
BEGIN
  IF v_secs <= 0 THEN
    RETURN;
  END IF;

  IF v_secs <= 2 * 86400 THEN
    v_res := '1m';
  ELSIF v_secs <= 60 * 86400 THEN
    v_res := '1h';
  ELSE
    v_res := '1d';
  END IF;

  -- step up to a coarser resolution while the point count would exceed the limit
  IF v_res = '1m' AND v_secs / 60 > v_max THEN
    v_res := '1h';
  END IF;
  IF v_res = '1h' AND v_secs / 3600 > v_max THEN
    v_res := '1d';
  END IF;

  IF v_res = '1m' THEN
    RETURN QUERY
      SELECT s.bucket, s.avg, s.min, s.max, s.n_good::bigint, '1m'::text
        FROM sample_1m s
       WHERE s.tag_id = p_tag_id AND s.bucket >= time_bucket('1 minute', p_from) AND s.bucket < p_to
       ORDER BY s.bucket;
  ELSIF v_res = '1h' THEN
    RETURN QUERY
      SELECT s.bucket, s.avg, s.min, s.max, s.n_good::bigint, '1h'::text
        FROM sample_1h s
       WHERE s.tag_id = p_tag_id AND s.bucket >= time_bucket('1 hour', p_from) AND s.bucket < p_to
       ORDER BY s.bucket;
  ELSE
    RETURN QUERY
      SELECT s.bucket, s.avg, s.min, s.max, s.n_good::bigint, '1d'::text
        FROM sample_1d s
       WHERE s.tag_id = p_tag_id AND s.bucket >= time_bucket('1 day', p_from, 'Asia/Karachi') AND s.bucket < p_to
       ORDER BY s.bucket;
  END IF;
END $$;

COMMENT ON FUNCTION ems_trend(integer, timestamptz, timestamptz, integer) IS
'Analog trend for one tag over [p_from, p_to). Reads sample_1m for spans up to 2 days, sample_1h up to 60 days, sample_1d (Asia/Karachi days) beyond; when the chosen resolution would return more than p_max_points rows it steps up to the next coarser one. Returns ts, avg, min, max, n_good and the resolution used (1m, 1h or 1d), ordered by ts. avg is NULL for buckets without a good sample.';

CREATE FUNCTION ems_energy(
  p_tag_ids integer[],
  p_from    timestamptz,
  p_to      timestamptz,
  p_grain   text)
RETURNS TABLE (tag_id integer, ts timestamptz, energy numeric, n_ok bigint,
               n_gap bigint, n_reset bigint, minutes bigint,
               expected_minutes bigint, complete boolean)
LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF p_grain NOT IN ('hour', 'day', 'month') THEN
    RAISE EXCEPTION 'ems_energy: unknown grain %, expected hour, day or month', p_grain
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN QUERY
  WITH src AS (
    SELECT e.tag_id, e.bucket, e.energy, e.n_ok, e.n_gap, e.n_reset, e.minutes
      FROM energy_1h e
     WHERE p_grain = 'hour' AND e.tag_id = ANY (p_tag_ids)
       AND e.bucket >= time_bucket('1 hour', p_from) AND e.bucket < p_to
    UNION ALL
    SELECT e.tag_id, e.bucket, e.energy, e.n_ok, e.n_gap, e.n_reset, e.minutes
      FROM energy_1d e
     WHERE p_grain = 'day' AND e.tag_id = ANY (p_tag_ids)
       AND e.bucket >= time_bucket('1 day', p_from, 'Asia/Karachi') AND e.bucket < p_to
    UNION ALL
    SELECT d.tag_id,
           time_bucket('1 month', d.bucket, 'Asia/Karachi'),
           sum(d.energy), sum(d.n_ok)::bigint, sum(d.n_gap)::bigint,
           sum(d.n_reset)::bigint, sum(d.minutes)::bigint
      FROM energy_1d d
     WHERE p_grain = 'month' AND d.tag_id = ANY (p_tag_ids)
       AND d.bucket >= time_bucket('1 month', p_from, 'Asia/Karachi') AND d.bucket < p_to
     GROUP BY d.tag_id, time_bucket('1 month', d.bucket, 'Asia/Karachi')
  ), sized AS (
    SELECT s.*,
           CASE p_grain
             WHEN 'hour'  THEN s.bucket + INTERVAL '1 hour'
             WHEN 'day'   THEN s.bucket + INTERVAL '1 day'
             ELSE ((s.bucket AT TIME ZONE 'Asia/Karachi') + INTERVAL '1 month') AT TIME ZONE 'Asia/Karachi'
           END AS bucket_end
      FROM src s
  ), expd AS (
    SELECT z.*,
           greatest(0, floor(extract(epoch FROM (
             least(z.bucket_end, p_to, now()) - greatest(z.bucket, p_from))) / 60))::bigint AS expected
      FROM sized z
  )
  SELECT x.tag_id, x.bucket, x.energy, x.n_ok::bigint, x.n_gap::bigint, x.n_reset::bigint,
         x.minutes::bigint, x.expected,
         (x.n_reset = 0 AND x.n_gap = 0 AND x.minutes = x.expected)
    FROM expd x
   ORDER BY x.tag_id, x.bucket;
END $$;

COMMENT ON FUNCTION ems_energy(integer[], timestamptz, timestamptz, text) IS
'Interval energy per tag and bucket over [p_from, p_to). p_grain is hour (energy_1h), day (energy_1d, Asia/Karachi days) or month (energy_1d summed into Asia/Karachi months); any other grain raises an exception. complete is true only when the bucket has no reset, no gap and minutes covered equals expected_minutes (bucket length clipped to [p_from, p_to] and to now()). Buckets without any energy interval are not returned.';

CREATE VIEW energy_daily_v AS
SELECT e.tag_id,
       t.key         AS tag_key,
       t.unit        AS unit,
       t.device_id   AS device_id,
       d.name        AS device_name,
       e.bucket      AS day,
       e.energy,
       CASE WHEN t.unit = 'Wh'   THEN e.energy / 1000 END AS energy_kwh,
       CASE WHEN t.unit = 'VARh' THEN e.energy / 1000 END AS energy_kvarh,
       e.n_ok, e.n_gap, e.n_reset, e.minutes
  FROM energy_1d e
  JOIN tag t    ON t.id = e.tag_id
  JOIN device d ON d.id = t.device_id;

COMMENT ON VIEW energy_daily_v IS
'Daily (Asia/Karachi) interval energy per tag from energy_1d, joined to tag and device. energy is in the tag unit; energy_kwh is energy/1000 when the unit is Wh, energy_kvarh when it is VARh, NULL otherwise.';
