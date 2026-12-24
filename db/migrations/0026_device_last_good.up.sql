-- 0026_device_last_good.up.sql : plan item F-17 (owner answer B1, 2026-12-18).
-- One row per meter: the minute of its newest good analog reading (sample_1m.n_good > 0, non-counter tags), so the
-- API no longer searches history to say "No data received since <time>". The collector moves it forward after each
-- stored batch (never back); no trigger on the reading tables, so inserting readings costs nothing extra there.
-- Filled once here from the last 30 days only (one index probe per tag, bounded so old chunks are not read). A meter
-- with nothing good in those 30 days gets no row: the screens then say "No data received in the last 30 days".
-- Lock: the foreign key locks `device` against changes until this file commits (that is, during the fill), so the
-- collector's config sync waits for it. The reading tables are not locked; the fill only reads them.
-- PostgreSQL only: SQL Server is frozen at version 15, so there is no db/mssql twin.
-- Down: drops the table (the values are rebuilt by the next up).

CREATE TABLE device_last_good (
  device_id    text        PRIMARY KEY REFERENCES device(id) ON DELETE CASCADE,
  last_good_at timestamptz NOT NULL
);

INSERT INTO device_last_good (device_id, last_good_at)
SELECT t.device_id, MAX(f.bucket)
  FROM tag t
 CROSS JOIN LATERAL (SELECT s.bucket
                       FROM sample_1m s
                      WHERE s.tag_id = t.id AND s.n_good > 0
                        AND s.bucket >= now() - INTERVAL '30 days' AND s.bucket <= now()
                      ORDER BY s.bucket DESC LIMIT 1) f
 WHERE NOT t.is_counter
 GROUP BY t.device_id;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ems_app_rw') THEN
    GRANT SELECT ON device_last_good TO ems_app_rw;
  END IF;
END $$;
