-- 0004_views.up.sql : dbo.energy_daily_v (same columns as PostgreSQL 0004) and the rpt schema
-- (report views for Power BI and other readers).
--
-- Local time: Asia/Karachi is a fixed +05:00 (no DST since 2009), so local columns use
-- DATEADD(hour, 5, utc). The contract (docs/db-contract.md) fixes this expression and the
-- conformance suite compares it with AT TIME ZONE 'Pakistan Standard Time'.

CREATE VIEW dbo.energy_daily_v AS
SELECT e.tag_id,
       t.[key]       AS tag_key,
       t.unit        AS unit,
       t.device_id   AS device_id,
       d.name        AS device_name,
       e.bucket      AS [day],
       e.energy,
       CASE WHEN t.unit = N'Wh'   THEN e.energy / CAST(1000 AS decimal(5, 0)) END AS energy_kwh,
       CASE WHEN t.unit = N'VARh' THEN e.energy / CAST(1000 AS decimal(5, 0)) END AS energy_kvarh,
       e.n_ok, e.n_gap, e.n_reset, e.minutes
  FROM dbo.energy_1d e
  JOIN dbo.tag t    ON t.id = e.tag_id
  JOIN dbo.device d ON d.id = t.device_id;
GO

CREATE SCHEMA rpt AUTHORIZATION dbo;
GO

-- Daily energy per tag with the Karachi calendar date. complete = 1 only when the day has no
-- reset, no gap and the minutes covered equal the minutes elapsed in the day (the day is
-- clipped to now, so today is complete while it is fully covered so far).
CREATE VIEW rpt.energy_daily AS
SELECT d.site_id,
       d.id          AS device_id,
       d.name        AS device_name,
       t.id          AS tag_id,
       t.[key]       AS tag_key,
       t.unit        AS unit,
       CAST(DATEADD(hour, 5, e.bucket) AS date) AS local_date,
       e.bucket      AS day_start_utc,
       e.energy,
       CASE WHEN t.unit = N'Wh'   THEN e.energy / CAST(1000 AS decimal(5, 0)) END AS energy_kwh,
       CASE WHEN t.unit = N'VARh' THEN e.energy / CAST(1000 AS decimal(5, 0)) END AS energy_kvarh,
       e.n_ok, e.n_gap, e.n_reset, e.minutes,
       x.expected_minutes,
       CAST(CASE WHEN e.n_reset = 0 AND e.n_gap = 0 AND e.minutes = x.expected_minutes
                 THEN 1 ELSE 0 END AS bit) AS complete
  FROM dbo.energy_1d e
  JOIN dbo.tag t    ON t.id = e.tag_id
  JOIN dbo.device d ON d.id = t.device_id
 CROSS APPLY (SELECT CASE WHEN DATEADD(day, 1, e.bucket) < SYSUTCDATETIME()
                          THEN DATEADD(day, 1, e.bucket) ELSE SYSUTCDATETIME() END AS end_eff) w
 CROSS APPLY (SELECT CASE WHEN w.end_eff <= e.bucket THEN CAST(0 AS bigint)
                          ELSE CAST(DATEDIFF(minute, e.bucket, w.end_eff) AS bigint) END AS expected_minutes) x;
GO

-- Hourly analog rollup with local time.
CREATE VIEW rpt.sample_hourly AS
SELECT d.site_id,
       d.id          AS device_id,
       d.name        AS device_name,
       t.id          AS tag_id,
       t.[key]       AS tag_key,
       t.unit        AS unit,
       s.bucket      AS hour_utc,
       DATEADD(hour, 5, s.bucket) AS hour_local,
       s.[avg], s.[min], s.[max], s.n_good, s.n_total, s.n_minutes
  FROM dbo.sample_1h s
  JOIN dbo.tag t    ON t.id = s.tag_id
  JOIN dbo.device d ON d.id = t.device_id;
GO

-- Daily analog rollup with the Karachi calendar date.
CREATE VIEW rpt.sample_daily AS
SELECT d.site_id,
       d.id          AS device_id,
       d.name        AS device_name,
       t.id          AS tag_id,
       t.[key]       AS tag_key,
       t.unit        AS unit,
       CAST(DATEADD(hour, 5, s.bucket) AS date) AS local_date,
       s.bucket      AS day_start_utc,
       s.[avg], s.[min], s.[max], s.n_good, s.n_total, s.n_minutes
  FROM dbo.sample_1d s
  JOIN dbo.tag t    ON t.id = s.tag_id
  JOIN dbo.device d ON d.id = t.device_id;
GO
