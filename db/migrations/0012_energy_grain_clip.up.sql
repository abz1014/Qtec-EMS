-- 0012_energy_grain_clip.up.sql : ems_energy day and month grains clip to [p_from, p_to).
-- No BEGIN/COMMIT here: the applier wraps the file in a transaction.
--
-- Bug fixed: 0004 read day buckets from time_bucket('1 day', p_from) and month buckets from
-- time_bucket('1 month', p_from) without clipping, so a window starting mid-month at month grain
-- also counted the days before p_from (and a window ending mid-day counted the rest of that day).
--
-- Method (same signature and result shape as 0004, so CREATE OR REPLACE keeps the grants):
--   * Fully covered Asia/Karachi days (day start >= p_from and day end <= p_to) come from energy_1d.
--   * The partial first and last day come from energy_1h rows inside the window and are summed per
--     day. Hours are UTC and equal PKT hours (+05:00), so hour buckets never straddle a day.
--   * Hour membership uses the existing hour-grain rule: hour h counts when
--     time_bucket('1 hour', p_from) <= h < p_to. Hour is the finest grain; a window edge inside an
--     hour is not split, so day and month totals equal the hour grain total for the same window.
--   * Month grain sums those clipped day rows per Asia/Karachi month.
--   * Labels: a clipped bucket keeps the label of its full calendar day or month (day start, month
--     start), which can be earlier than p_from. Its values only cover energy inside the window.
--   * Cost: the interior is one energy_1d range scan on (tag_id, bucket) as before. The edges add at
--     most two energy_1h range scans of up to 24 rows per tag each.

CREATE OR REPLACE FUNCTION ems_energy(
  p_tag_ids integer[],
  p_from    timestamptz,
  p_to      timestamptz,
  p_grain   text)
RETURNS TABLE (tag_id integer, ts timestamptz, energy numeric, n_ok bigint,
               n_gap bigint, n_reset bigint, minutes bigint,
               expected_minutes bigint, complete boolean)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  -- first and last whole-day boundaries inside the window, and the hour holding p_from
  v_fs timestamptz;
  v_fe timestamptz;
  v_hf timestamptz;
BEGIN
  IF p_grain NOT IN ('hour', 'day', 'month') THEN
    RAISE EXCEPTION 'ems_energy: unknown grain %, expected hour, day or month', p_grain
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_to <= p_from THEN
    RETURN;
  END IF;

  v_hf := time_bucket('1 hour', p_from);
  v_fe := time_bucket('1 day', p_to, 'Asia/Karachi');
  v_fs := time_bucket('1 day', p_from, 'Asia/Karachi');
  IF v_fs < p_from THEN
    v_fs := ((v_fs AT TIME ZONE 'Asia/Karachi') + INTERVAL '1 day') AT TIME ZONE 'Asia/Karachi';
  END IF;

  RETURN QUERY
  WITH dsrc AS (
    -- whole days inside the window
    SELECT e.tag_id, e.bucket, e.energy, e.n_ok, e.n_gap, e.n_reset, e.minutes
      FROM energy_1d e
     WHERE p_grain IN ('day', 'month') AND e.tag_id = ANY (p_tag_ids)
       AND e.bucket >= v_fs AND e.bucket < v_fe
    UNION ALL
    -- partial first day, then partial last day, from hourly rows (when the window sits inside one
    -- day, v_fs > v_fe and the second range starts at v_fs, so no hour is counted twice)
    SELECT h.tag_id, time_bucket('1 day', h.bucket, 'Asia/Karachi'),
           sum(h.energy), sum(h.n_ok), sum(h.n_gap), sum(h.n_reset), sum(h.minutes)
      FROM energy_1h h
     WHERE p_grain IN ('day', 'month') AND h.tag_id = ANY (p_tag_ids)
       AND h.bucket >= v_hf AND h.bucket < least(v_fs, p_to)
     GROUP BY h.tag_id, time_bucket('1 day', h.bucket, 'Asia/Karachi')
    UNION ALL
    SELECT h.tag_id, time_bucket('1 day', h.bucket, 'Asia/Karachi'),
           sum(h.energy), sum(h.n_ok), sum(h.n_gap), sum(h.n_reset), sum(h.minutes)
      FROM energy_1h h
     WHERE p_grain IN ('day', 'month') AND h.tag_id = ANY (p_tag_ids)
       AND h.bucket >= greatest(v_fe, v_fs, v_hf) AND h.bucket < p_to
     GROUP BY h.tag_id, time_bucket('1 day', h.bucket, 'Asia/Karachi')
  ), src AS (
    SELECT e.tag_id, e.bucket, e.energy, e.n_ok, e.n_gap, e.n_reset, e.minutes
      FROM energy_1h e
     WHERE p_grain = 'hour' AND e.tag_id = ANY (p_tag_ids)
       AND e.bucket >= v_hf AND e.bucket < p_to
    UNION ALL
    SELECT d.tag_id, d.bucket, d.energy, d.n_ok, d.n_gap, d.n_reset, d.minutes
      FROM dsrc d
     WHERE p_grain = 'day'
    UNION ALL
    SELECT d.tag_id,
           time_bucket('1 month', d.bucket, 'Asia/Karachi'),
           sum(d.energy), sum(d.n_ok)::bigint, sum(d.n_gap)::bigint,
           sum(d.n_reset)::bigint, sum(d.minutes)::bigint
      FROM dsrc d
     WHERE p_grain = 'month'
     GROUP BY d.tag_id, time_bucket('1 month', d.bucket, 'Asia/Karachi')
  ), sized AS (
    SELECT s.*,
           CASE p_grain
             WHEN 'hour'  THEN s.bucket + INTERVAL '1 hour'
             WHEN 'day'   THEN ((s.bucket AT TIME ZONE 'Asia/Karachi') + INTERVAL '1 day') AT TIME ZONE 'Asia/Karachi'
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
'Interval energy per tag and bucket over [p_from, p_to). p_grain is hour (energy_1h), day (Asia/Karachi days) or month (Asia/Karachi months); any other grain raises an exception. Day and month buckets are clipped to the window: whole days come from energy_1d, the partial first and last day from the energy_1h rows inside the window, so a bucket only counts in-window energy (hour is the finest grain and a window edge inside an hour is not split). A clipped bucket keeps the label of its full day or month start. complete is true only when the bucket has no reset, no gap and minutes covered equals expected_minutes (bucket length clipped to [p_from, p_to] and to now()). Buckets without any energy interval are not returned; an empty or inverted window returns no rows.';
