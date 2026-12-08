-- 0012_energy_grain_clip.down.sql : restore the 0004 ems_energy body (unclipped day and month grains).

CREATE OR REPLACE FUNCTION ems_energy(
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
